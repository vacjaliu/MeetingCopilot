import AVFoundation
import AppKit
import CoreMedia
import Foundation
import ScreenCaptureKit

struct CaptureApp: Codable {
    let bundleId: String
    let name: String
    let pid: Int32
}

enum CaptureFailure: Error, LocalizedError {
    case usage
    case appNotFound(String)
    case displayUnavailable

    var errorDescription: String? {
        switch self {
        case .usage:
            return "usage: meetingcopilot-audio-capture list | capture <bundle-id>"
        case .appNotFound(let bundleId):
            return "application is not available to ScreenCaptureKit: \(bundleId)"
        case .displayUnavailable:
            return "no display is available for application audio capture"
        }
    }
}

final class AudioOutput: NSObject, SCStreamOutput {
    private let output = FileHandle.standardOutput
    private var loggedFormat = false

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of outputType: SCStreamOutputType) {
        guard outputType == .audio, sampleBuffer.isValid, sampleBuffer.numSamples > 0 else { return }
        guard let format = sampleBuffer.formatDescription?.audioStreamBasicDescription else {
            fputs("missing audio stream description\n", stderr)
            return
        }
        if !loggedFormat {
            loggedFormat = true
            fputs("AUDIO_FORMAT rate=\(format.mSampleRate) channels=\(format.mChannelsPerFrame) bits=\(format.mBitsPerChannel) flags=\(format.mFormatFlags)\n", stderr)
        }

        var needed = 0
        var blockBuffer: CMBlockBuffer?
        let first = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: &needed,
            bufferListOut: nil,
            bufferListSize: 0,
            blockBufferAllocator: kCFAllocatorDefault,
            blockBufferMemoryAllocator: kCFAllocatorDefault,
            flags: UInt32(kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment),
            blockBufferOut: &blockBuffer
        )
        guard first == noErr, needed > 0 else {
            fputs("audio buffer size failed: \(first)\n", stderr)
            return
        }

        let raw = UnsafeMutableRawPointer.allocate(byteCount: needed, alignment: 16)
        defer { raw.deallocate() }
        let list = raw.bindMemory(to: AudioBufferList.self, capacity: 1)
        let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: nil,
            bufferListOut: list,
            bufferListSize: needed,
            blockBufferAllocator: kCFAllocatorDefault,
            blockBufferMemoryAllocator: kCFAllocatorDefault,
            flags: UInt32(kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment),
            blockBufferOut: &blockBuffer
        )
        guard status == noErr else {
            fputs("audio buffer read failed: \(status)\n", stderr)
            return
        }

        let buffers = UnsafeMutableAudioBufferListPointer(list)
        guard let firstBuffer = buffers.first, let firstData = firstBuffer.mData else { return }
        let byteCount = Int(firstBuffer.mDataByteSize)
        guard byteCount > 0 else { return }

        var payload = Data(bytes: firstData, count: byteCount)
        if buffers.count > 1 {
            let sampleCount = byteCount / MemoryLayout<Float>.size
            payload.withUnsafeMutableBytes { destination in
                guard let out = destination.bindMemory(to: Float.self).baseAddress else { return }
                for index in 0..<sampleCount {
                    var sum = out[index]
                    for bufferIndex in 1..<buffers.count {
                        guard let data = buffers[bufferIndex].mData else { continue }
                        sum += data.assumingMemoryBound(to: Float.self)[index]
                    }
                    out[index] = sum / Float(buffers.count)
                }
            }
        }

        var length = UInt32(payload.count).littleEndian
        let header = Data(bytes: &length, count: MemoryLayout<UInt32>.size)
        do {
            try output.write(contentsOf: header)
            try output.write(contentsOf: payload)
        } catch {
            fputs("stdout write failed: \(error.localizedDescription)\n", stderr)
        }
    }
}

@main
struct MeetingCopilotAudioCapture {
    static func main() async {
        do {
            let args = CommandLine.arguments
            guard args.count >= 2 else { throw CaptureFailure.usage }
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)

            if args[1] == "list" {
                let regularBundleIds = Set(
                    NSWorkspace.shared.runningApplications
                        .filter { $0.activationPolicy == .regular }
                        .compactMap(\.bundleIdentifier)
                )
                let apps = content.applications
                    .filter {
                        !$0.bundleIdentifier.isEmpty &&
                        regularBundleIds.contains($0.bundleIdentifier) &&
                        $0.processID != ProcessInfo.processInfo.processIdentifier
                    }
                    .map { CaptureApp(bundleId: $0.bundleIdentifier, name: $0.applicationName, pid: $0.processID) }
                    .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
                FileHandle.standardOutput.write(try JSONEncoder().encode(apps))
                return
            }

            guard args[1] == "capture", args.count >= 3 else { throw CaptureFailure.usage }
            let bundleId = args[2]
            guard let app = content.applications.first(where: { $0.bundleIdentifier == bundleId }) else {
                throw CaptureFailure.appNotFound(bundleId)
            }
            guard let display = content.displays.first else { throw CaptureFailure.displayUnavailable }

            let filter = SCContentFilter(display: display, including: [app], exceptingWindows: [])
            let configuration = SCStreamConfiguration()
            configuration.capturesAudio = true
            configuration.excludesCurrentProcessAudio = true
            configuration.sampleRate = 16_000
            configuration.channelCount = 1
            configuration.width = 2
            configuration.height = 2
            configuration.minimumFrameInterval = CMTime(value: 1, timescale: 1)
            configuration.queueDepth = 3

            let output = AudioOutput()
            let queue = DispatchQueue(label: "MeetingCopilot.AppAudio", qos: .userInitiated)
            let stream = SCStream(filter: filter, configuration: configuration, delegate: nil)
            try stream.addStreamOutput(output, type: .audio, sampleHandlerQueue: queue)
            try await stream.startCapture()
            fputs("CAPTURE_READY bundle=\(bundleId) name=\(app.applicationName)\n", stderr)

            while true {
                // Electron terminates this helper on stop.
                try await Task.sleep(for: .seconds(3600))
            }
        } catch {
            fputs("CAPTURE_ERROR \(error.localizedDescription)\n", stderr)
            exit(2)
        }
    }
}
