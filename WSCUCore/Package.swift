// swift-tools-version: 6.0
import PackageDescription

// Everything the app decides, with no Apple UI, Firebase or voice code, so it can be tested
// anywhere with `swift test`.
let package = Package(
    name: "WSCUCore",
    platforms: [.iOS(.v18), .macOS(.v15)],
    products: [.library(name: "WSCUCore", targets: ["WSCUCore"])],
    targets: [
        .target(name: "WSCUCore"),
        .testTarget(name: "WSCUCoreTests", dependencies: ["WSCUCore"]),
    ]
)
