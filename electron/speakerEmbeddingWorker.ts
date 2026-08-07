/** Dedicated biometric inference process. Never blocks ASR or Electron main. */
import { parentPort as threadPort } from 'worker_threads';
import * as ort from 'onnxruntime-node';
import type {
  DiarizationPipeline,
  EmbeddingModel,
  OrtRuntime,
  SegmentationModel,
} from 'diarization-js';
import type {
  SpeakerEmbeddingInMessage,
  SpeakerEmbeddingOutMessage,
} from './speakerEmbeddingContract';
import { annotateTurnsWithOverlap, detectOverlapIntervals } from './speakerOverlap';

const MODEL_ID = 'pyannote/wespeaker-voxceleb-resnet34-LM';
const MODEL_VERSION = 'diarization-js-community-1@0.1.0';

interface UtilPort {
  on(event: 'message', callback: (event: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}

const utilPort = (process as NodeJS.Process & { parentPort?: UtilPort }).parentPort;
if (!utilPort && !threadPort) throw new Error('speaker embedding worker requires a parent port');

function post(message: SpeakerEmbeddingOutMessage): void {
  if (utilPort) utilPort.postMessage(message);
  else threadPort!.postMessage(message);
}

function listen(callback: (message: SpeakerEmbeddingInMessage) => void): void {
  if (utilPort) utilPort.on('message', (event) => callback(event.data as SpeakerEmbeddingInMessage));
  else threadPort!.on('message', (message) => callback(message as SpeakerEmbeddingInMessage));
}

let cacheDir = '';
interface Models {
  embedding: EmbeddingModel;
  diarization: DiarizationPipeline;
  overlapSegmentation: SegmentationModel;
}
let modelPromise: Promise<Models> | null = null;
let chain = Promise.resolve();
const dynamicImport = new Function('specifier', 'return import(specifier)') as
  (specifier: string) => Promise<typeof import('diarization-js')>;
const diarizationModule = dynamicImport('diarization-js');

async function loadModels(): Promise<Models> {
  if (!cacheDir) throw new Error('speaker embedding worker is not initialized');
  if (!modelPromise) {
    modelPromise = diarizationModule.then(async ({
      DiarizationPipeline,
      EmbeddingModel,
      SegmentationModel,
      ensureArtifacts,
    }) => {
      const artifacts = await ensureArtifacts({ cacheDir });
      const runtime = ort as unknown as OrtRuntime;
      const [embedding, diarization, overlapSegmentation] = await Promise.all([
        EmbeddingModel.load(artifacts.embeddingModel, runtime, { executionProviders: ['cpu'] }),
        DiarizationPipeline.create({
          ort: runtime,
          segmentationModel: artifacts.segmentationModel,
          embeddingModel: artifacts.embeddingModel,
          pldaParamsJson: artifacts.pldaParamsJson,
          executionProviders: ['cpu'],
          embeddingExcludeOverlap: true,
          minDurationOn: 0.2,
          minDurationOff: 0.15,
        }),
        SegmentationModel.load(artifacts.segmentationModel, runtime, { executionProviders: ['cpu'] }),
      ]);
      return { embedding, diarization, overlapSegmentation };
    });
  }
  return modelPromise;
}

async function embed(requestId: string, raw: Float32Array): Promise<void> {
  try {
    // Structured clone may materialize another typed-array view.
    const pcm = raw instanceof Float32Array
      ? raw
      : new Float32Array((raw as unknown as { buffer: ArrayBuffer }).buffer);
    if (pcm.length < 16_000) throw new Error('speech sample is shorter than 1 second');
    // Bound CPU and memory. The speaker model needs voice characteristics,
    // not the complete monologue; use at most a clean 12-second sample.
    const embeddingPcm = pcm.length > 192_000 ? pcm.slice(0, 192_000) : pcm;
    const diarizationPcm = pcm.length > 480_000 ? pcm.slice(0, 480_000) : pcm;
    const diarizationComplete = diarizationPcm.length === pcm.length;
    const { pyannoteFbank } = await diarizationModule;
    const features = pyannoteFbank(embeddingPcm);
    const models = await loadModels();
    const vector = await models.embedding.embed(features.data, features.numFrames, features.numBins);
    let turns: Array<{ startMs: number; endMs: number; localSpeaker: string; overlap: boolean }> = [];
    let voices: Array<{ localSpeaker: string; speechMs: number; embedding: number[] }> = [];
    try {
      const diarized = await models.diarization.run(diarizationPcm, 16_000);
      const rawOverlap = await models.overlapSegmentation.run(diarizationPcm, {
        windowSec: 10,
        stepRatio: 0.2,
        sampleRate: 16_000,
        batchSize: 32,
      });
      const detectedOverlap = detectOverlapIntervals({
        ...rawOverlap,
        windowSec: 10,
      }, Math.round(diarizationPcm.length / 16));
      const rawTurns = diarized.result.segments
        .map((turn) => ({
          startMs: Math.max(0, Math.round(turn.start * 1000)),
          endMs: Math.min(Math.round((diarizationPcm.length / 16_000) * 1000), Math.round(turn.end * 1000)),
          localSpeaker: turn.speaker,
        }))
        .filter((turn) => turn.endMs > turn.startMs);
      turns = annotateTurnsWithOverlap(rawTurns, detectedOverlap);
      // Never lose the safety signal when clustering emitted no covering turn.
      // A synthetic overlap-only turn cannot produce a voice embedding, but it
      // ensures attribution labels the utterance mixed instead of learning the
      // whole (contaminated) embedding through the no-turn fallback.
      for (const interval of detectedOverlap) {
        const represented = turns.some((turn) =>
          turn.overlap &&
          Math.min(turn.endMs, interval.endMs) - Math.max(turn.startMs, interval.startMs) >= 80,
        );
        if (!represented) {
          turns.push({
            ...interval,
            localSpeaker: '__overlap__',
            overlap: true,
          });
        }
      }
      turns.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
      const speakers = [...new Set(turns.filter((turn) => !turn.overlap).map((turn) => turn.localSpeaker))];
      voices = (await Promise.all(speakers.map(async (localSpeaker) => {
        const pieces = turns
          .filter((turn) => turn.localSpeaker === localSpeaker && !turn.overlap)
          .map((turn) => diarizationPcm.subarray(Math.round(turn.startMs * 16), Math.round(turn.endMs * 16)));
        const length = pieces.reduce((sum, piece) => sum + piece.length, 0);
        if (length < 16_000) return null;
        const speech = new Float32Array(length);
        let offset = 0;
        for (const piece of pieces) {
          speech.set(piece, offset);
          offset += piece.length;
        }
        const voiceFeatures = pyannoteFbank(speech);
        const voiceVector = await models.embedding.embed(
          voiceFeatures.data,
          voiceFeatures.numFrames,
          voiceFeatures.numBins,
        );
        return {
          localSpeaker,
          speechMs: Math.round(length / 16),
          embedding: Array.from(voiceVector),
        };
      }))).filter((voice): voice is NonNullable<typeof voice> => voice !== null);
    } catch (error) {
      // Attribution still works at utterance level if diarization fails. Never
      // delay or discard the transcript because an auxiliary model failed.
      console.warn('[speaker-embedding] diarization failed:', (error as Error).message);
    }
    post({
      type: 'result',
      requestId,
      embedding: Array.from(vector),
      modelId: MODEL_ID,
      modelVersion: MODEL_VERSION,
      turns,
      voices,
      diarizationComplete,
    });
  } catch (error) {
    post({ type: 'error', requestId, message: (error as Error).message, fatal: false });
  }
}

listen((message) => {
  if (message.type === 'init') {
    cacheDir = message.cacheDir;
    post({ type: 'ready', modelId: MODEL_ID, modelVersion: MODEL_VERSION });
  } else if (message.type === 'embed') {
    // ORT calls are serialized in this process. ASR continues independently.
    chain = chain.then(() => embed(message.requestId, message.pcm));
  } else if (message.type === 'shutdown') {
    void chain.finally(() => process.exit(0));
  }
});
