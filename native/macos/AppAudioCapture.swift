import AppKit
import AudioToolbox
import AVFoundation
import CoreAudio
import Foundation

struct CaptureApp: Codable {
    let bundleId: String
    let name: String
    let pid: Int32
}

enum CaptureFailure: Error, LocalizedError {
    case usage
    case appNotFound(String)
    case audioProcessesUnavailable(String)
    case coreAudio(String, OSStatus)
    case unsupportedFormat(AudioStreamBasicDescription)

    var errorDescription: String? {
        switch self {
        case .usage:
            return "usage: meetingcopilot-audio-capture list | capture <bundle-id>"
        case .appNotFound(let bundleId):
            return "application is not running: \(bundleId)"
        case .audioProcessesUnavailable(let bundleId):
            return "no active Core Audio process is available for \(bundleId)"
        case .coreAudio(let operation, let status):
            return "\(operation) failed with Core Audio status \(status)"
        case .unsupportedFormat(let format):
            return "unsupported tap format id=\(format.mFormatID) flags=\(format.mFormatFlags) bits=\(format.mBitsPerChannel)"
        }
    }
}

private extension AudioObjectID {
    static let system = AudioObjectID(kAudioObjectSystemObject)
    static let unknown = AudioObjectID(kAudioObjectUnknown)
}

private func readProperty<T>(
    _ objectID: AudioObjectID,
    selector: AudioObjectPropertySelector,
    defaultValue: T,
    qualifierSize: UInt32 = 0,
    qualifierData: UnsafeRawPointer? = nil
) throws -> T {
    var address = AudioObjectPropertyAddress(
        mSelector: selector,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var size = UInt32(MemoryLayout<T>.size)
    var value = defaultValue
    let status = withUnsafeMutablePointer(to: &value) {
        AudioObjectGetPropertyData(objectID, &address, qualifierSize, qualifierData, &size, $0)
    }
    guard status == noErr else { throw CaptureFailure.coreAudio("read property \(selector)", status) }
    return value
}

private func readArray<T>(_ objectID: AudioObjectID, selector: AudioObjectPropertySelector) throws -> [T] {
    var address = AudioObjectPropertyAddress(
        mSelector: selector,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var size: UInt32 = 0
    var status = AudioObjectGetPropertyDataSize(objectID, &address, 0, nil, &size)
    guard status == noErr else { throw CaptureFailure.coreAudio("read property size \(selector)", status) }
    var values = [T](unsafeUninitializedCapacity: Int(size) / MemoryLayout<T>.stride) { _, count in
        count = Int(size) / MemoryLayout<T>.stride
    }
    status = values.withUnsafeMutableBytes {
        AudioObjectGetPropertyData(objectID, &address, 0, nil, &size, $0.baseAddress!)
    }
    guard status == noErr else { throw CaptureFailure.coreAudio("read property \(selector)", status) }
    return values
}

private func readString(_ objectID: AudioObjectID, selector: AudioObjectPropertySelector) throws -> String {
    let value: CFString = try readProperty(objectID, selector: selector, defaultValue: "" as CFString)
    return value as String
}

private func translatePID(_ pid: pid_t) throws -> AudioObjectID {
    var qualifier = pid
    return try withUnsafePointer(to: &qualifier) {
        try readProperty(
            .system,
            selector: kAudioHardwarePropertyTranslatePIDToProcessObject,
            defaultValue: AudioObjectID.unknown,
            qualifierSize: UInt32(MemoryLayout<pid_t>.size),
            qualifierData: $0
        )
    }
}

private func matchingAudioProcesses(bundleId: String, mainPID: pid_t) throws -> [(AudioObjectID, String, Bool)] {
    let processObjects: [AudioObjectID] = try readArray(.system, selector: kAudioHardwarePropertyProcessObjectList)
    let exact = bundleId.lowercased()
    var matches = processObjects.compactMap { objectID -> (AudioObjectID, String, Bool)? in
        guard let candidate = try? readString(objectID, selector: kAudioProcessPropertyBundleID), !candidate.isEmpty else {
            return nil
        }
        let normalized = candidate.lowercased()
        guard normalized == exact || normalized.hasPrefix(exact + ".") else { return nil }
        let runningValue: UInt32 = (try? readProperty(
            objectID,
            selector: kAudioProcessPropertyIsRunningOutput,
            defaultValue: UInt32(0)
        )) ?? 0
        return (objectID, candidate, runningValue != 0)
    }

    if let mainObject = try? translatePID(mainPID), mainObject != .unknown,
       !matches.contains(where: { $0.0 == mainObject }) {
        let runningValue: UInt32 = (try? readProperty(
            mainObject,
            selector: kAudioProcessPropertyIsRunningOutput,
            defaultValue: UInt32(0)
        )) ?? 0
        matches.append((mainObject, bundleId, runningValue != 0))
    }
    return matches
}

private func runningAudioProcessDescription() -> String {
    guard let processObjects: [AudioObjectID] = try? readArray(
        .system,
        selector: kAudioHardwarePropertyProcessObjectList
    ) else { return "unavailable" }
    return processObjects.compactMap { objectID -> String? in
        let runningValue: UInt32 = (try? readProperty(
            objectID,
            selector: kAudioProcessPropertyIsRunningOutput,
            defaultValue: UInt32(0)
        )) ?? 0
        guard runningValue != 0 else { return nil }
        let bundle = (try? readString(objectID, selector: kAudioProcessPropertyBundleID)) ?? ""
        let pid: pid_t = (try? readProperty(
            objectID,
            selector: kAudioProcessPropertyPID,
            defaultValue: pid_t(0)
        )) ?? 0
        return "\(objectID):pid=\(pid):bundle=\(bundle)"
    }.joined(separator: ",")
}

private final class PCMFrameWriter: @unchecked Sendable {
    private let output = FileHandle.standardOutput
    private let sourceSampleRate: Double
    private var nextSampleOffset = 0.0
    private var loggedCallback = false

    init(format: AudioStreamBasicDescription) throws {
        guard format.mFormatID == kAudioFormatLinearPCM,
              format.mFormatFlags & kAudioFormatFlagIsFloat != 0,
              format.mBitsPerChannel == 32,
              format.mSampleRate > 0 else {
            throw CaptureFailure.unsupportedFormat(format)
        }
        sourceSampleRate = format.mSampleRate
        fputs(
            "AUDIO_FORMAT rate=\(format.mSampleRate) channels=\(format.mChannelsPerFrame) bits=\(format.mBitsPerChannel) flags=\(format.mFormatFlags)\n",
            stderr
        )
    }

    func write(_ inputData: UnsafePointer<AudioBufferList>) {
        if !loggedCallback {
            loggedCallback = true
            fputs("AUDIO_CALLBACK buffers=\(inputData.pointee.mNumberBuffers) firstBytes=\(inputData.pointee.mBuffers.mDataByteSize) firstChannels=\(inputData.pointee.mBuffers.mNumberChannels)\n", stderr)
        }
        guard inputData.pointee.mNumberBuffers > 0 else { return }
        let first = inputData.pointee.mBuffers
        guard let raw = first.mData else { return }
        let input = raw.assumingMemoryBound(to: Float.self)
        let count = Int(first.mDataByteSize) / MemoryLayout<Float>.size
        guard count > 0 else { return }

        let step = sourceSampleRate / 16_000.0
        var samples = [Float]()
        samples.reserveCapacity(max(1, Int(Double(count) / step) + 1))
        while nextSampleOffset < Double(count) {
            samples.append(input[Int(nextSampleOffset)])
            nextSampleOffset += step
        }
        nextSampleOffset -= Double(count)
        guard !samples.isEmpty else { return }

        let payload = samples.withUnsafeBytes { Data($0) }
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

private final class ProcessAudioTap: @unchecked Sendable {
    private var tapID = AudioObjectID.unknown
    private var aggregateDeviceID = AudioObjectID.unknown
    private var deviceProcID: AudioDeviceIOProcID?
    private let queue = DispatchQueue(label: "MeetingCopilot.ProcessAudioTap", qos: .userInitiated)
    private var writer: PCMFrameWriter?

    func start(processes: [AudioObjectID], bundleIDs: [String]) throws -> AudioStreamBasicDescription {
        let tapDescription = CATapDescription(monoMixdownOfProcesses: processes)
        tapDescription.uuid = UUID()
        tapDescription.name = "MeetingCopilot application audio"
        tapDescription.isPrivate = true
        tapDescription.muteBehavior = .unmuted
        if #available(macOS 26.0, *) {
            tapDescription.bundleIDs = bundleIDs
            tapDescription.isProcessRestoreEnabled = true
        }

        var status = AudioHardwareCreateProcessTap(tapDescription, &tapID)
        guard status == noErr else { throw CaptureFailure.coreAudio("create process tap", status) }

        let tapFormat: AudioStreamBasicDescription = try readProperty(
            tapID,
            selector: kAudioTapPropertyFormat,
            defaultValue: AudioStreamBasicDescription()
        )
        writer = try PCMFrameWriter(format: tapFormat)

        let outputDevice: AudioObjectID = try readProperty(
            .system,
            selector: kAudioHardwarePropertyDefaultSystemOutputDevice,
            defaultValue: .unknown
        )
        let outputUID = try readString(outputDevice, selector: kAudioDevicePropertyDeviceUID)
        let aggregateUID = UUID().uuidString
        let description: [String: Any] = [
            kAudioAggregateDeviceNameKey: "MeetingCopilot Tap",
            kAudioAggregateDeviceUIDKey: aggregateUID,
            kAudioAggregateDeviceMainSubDeviceKey: outputUID,
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceIsStackedKey: false,
            kAudioAggregateDeviceTapAutoStartKey: true,
            kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: outputUID]],
            kAudioAggregateDeviceTapListKey: [[
                kAudioSubTapDriftCompensationKey: true,
                kAudioSubTapUIDKey: tapDescription.uuid.uuidString,
            ]],
        ]
        status = AudioHardwareCreateAggregateDevice(description as CFDictionary, &aggregateDeviceID)
        guard status == noErr else { throw CaptureFailure.coreAudio("create aggregate device", status) }

        let frameWriter = writer
        status = AudioDeviceCreateIOProcIDWithBlock(&deviceProcID, aggregateDeviceID, queue) {
            _, inputData, _, _, _ in
            frameWriter?.write(inputData)
        }
        guard status == noErr else { throw CaptureFailure.coreAudio("create aggregate device IO proc", status) }
        status = AudioDeviceStart(aggregateDeviceID, deviceProcID)
        guard status == noErr else { throw CaptureFailure.coreAudio("start aggregate device", status) }
        return tapFormat
    }

    func stop() {
        if aggregateDeviceID != .unknown {
            _ = AudioDeviceStop(aggregateDeviceID, deviceProcID)
            if let deviceProcID { _ = AudioDeviceDestroyIOProcID(aggregateDeviceID, deviceProcID) }
            _ = AudioHardwareDestroyAggregateDevice(aggregateDeviceID)
        }
        if tapID != .unknown { _ = AudioHardwareDestroyProcessTap(tapID) }
        aggregateDeviceID = .unknown
        tapID = .unknown
        deviceProcID = nil
        writer = nil
    }

    deinit { stop() }
}

@main
struct MeetingCopilotAudioCapture {
    static func main() async {
        do {
            let args = CommandLine.arguments
            guard args.count >= 2 else { throw CaptureFailure.usage }
            let applications = NSWorkspace.shared.runningApplications
                .filter {
                    $0.activationPolicy == .regular &&
                    $0.processIdentifier != ProcessInfo.processInfo.processIdentifier &&
                    $0.bundleIdentifier?.isEmpty == false
                }

            if args[1] == "list" {
                let apps = applications.compactMap { app -> CaptureApp? in
                    guard let bundleId = app.bundleIdentifier else { return nil }
                    return CaptureApp(
                        bundleId: bundleId,
                        name: app.localizedName ?? bundleId,
                        pid: app.processIdentifier
                    )
                }.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
                FileHandle.standardOutput.write(try JSONEncoder().encode(apps))
                return
            }

            guard args[1] == "capture", args.count >= 3 else { throw CaptureFailure.usage }
            let bundleId = args[2]
            guard let app = applications.first(where: { $0.bundleIdentifier == bundleId }) else {
                throw CaptureFailure.appNotFound(bundleId)
            }
            let matches = try matchingAudioProcesses(bundleId: bundleId, mainPID: app.processIdentifier)
            guard !matches.isEmpty else { throw CaptureFailure.audioProcessesUnavailable(bundleId) }

            let tap = ProcessAudioTap()
            _ = try tap.start(
                processes: matches.map(\.0),
                bundleIDs: Array(Set(matches.map(\.1))).sorted()
            )
            let processDescription = matches.map { "\($0.0):\($0.1):running=\($0.2)" }.joined(separator: ",")
            fputs(
                "CAPTURE_READY bundle=\(bundleId) name=\(app.localizedName ?? bundleId) processes=\(processDescription) active=\(runningAudioProcessDescription())\n",
                stderr
            )

            while true {
                try await Task.sleep(for: .seconds(3600))
            }
        } catch {
            fputs("CAPTURE_ERROR \(error.localizedDescription)\n", stderr)
            exit(2)
        }
    }
}
