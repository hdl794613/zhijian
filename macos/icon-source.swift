// 纸间 macOS app icon. Run: swift macos/icon-source.swift macos/AppIcon.png
// The drawing is vector based; the output PNG is used to build icon.icns.
import AppKit
import CoreGraphics

let destination = CommandLine.arguments.dropFirst().first ?? "macos/AppIcon.png"
let side = CommandLine.arguments.dropFirst(2).first == "--readme" ? 192 : 1024
guard let bitmap = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: side, pixelsHigh: side,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
    isPlanar: false, colorSpaceName: .deviceRGB,
    bytesPerRow: 0, bitsPerPixel: 0
), let graphics = NSGraphicsContext(bitmapImageRep: bitmap) else {
    fatalError("Could not create icon canvas")
}

func color(_ hex: UInt32, alpha: CGFloat = 1) -> CGColor {
    CGColor(colorSpace: CGColorSpaceCreateDeviceRGB(), components: [
        CGFloat((hex >> 16) & 0xff) / 255,
        CGFloat((hex >> 8) & 0xff) / 255,
        CGFloat(hex & 0xff) / 255,
        alpha
    ])!
}

func rounded(_ rect: CGRect, _ radius: CGFloat) -> CGPath {
    CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
}

NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = graphics
let context = graphics.cgContext
context.setAllowsAntialiasing(true)
context.setShouldAntialias(true)
context.clear(CGRect(x: 0, y: 0, width: side, height: side))
context.scaleBy(x: CGFloat(side) / 1024, y: CGFloat(side) / 1024)

// Deep forest ceramic tile, softly lit at the upper edge.
let tile = rounded(CGRect(x: 42, y: 42, width: 940, height: 940), 216)
context.saveGState()
context.setShadow(offset: CGSize(width: 0, height: -22), blur: 32, color: color(0x102f25, alpha: 0.24))
context.addPath(tile)
context.setFillColor(color(0x315b4b))
context.fillPath()
context.restoreGState()
context.saveGState()
context.addPath(tile)
context.clip()
let backgroundGradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: [
    color(0x638777), color(0x3d6857), color(0x244d3e)
] as CFArray, locations: [0, 0.48, 1])!
context.drawLinearGradient(backgroundGradient,
    start: CGPoint(x: 230, y: 1000), end: CGPoint(x: 850, y: 70), options: [])
// Quiet edge glint gives the tile depth without adding visual noise at small sizes.
context.addPath(rounded(CGRect(x: 55, y: 55, width: 914, height: 914), 204))
context.setStrokeColor(color(0xffffff, alpha: 0.16))
context.setLineWidth(3)
context.strokePath()
context.restoreGState()

// A second sheet peeks out behind the main page.
context.saveGState()
context.translateBy(x: 512, y: 512)
context.rotate(by: .pi / 25)
context.translateBy(x: -512, y: -512)
let backPage = rounded(CGRect(x: 263, y: 184, width: 536, height: 680), 43)
context.setShadow(offset: CGSize(width: 10, height: -20), blur: 24, color: color(0x10291f, alpha: 0.30))
context.addPath(backPage)
context.setFillColor(color(0xb7caba))
context.fillPath()
context.setShadow(offset: .zero, blur: 0)
context.addPath(rounded(CGRect(x: 277, y: 198, width: 508, height: 652), 32))
context.setStrokeColor(color(0xffffff, alpha: 0.42))
context.setLineWidth(3)
context.strokePath()
context.restoreGState()

// Main sheet: warm ivory, folded corner and a large Songti character.
context.saveGState()
context.translateBy(x: 512, y: 512)
context.rotate(by: -.pi / 52)
context.translateBy(x: -512, y: -512)
let page = CGMutablePath()
page.move(to: CGPoint(x: 284, y: 170))
page.addLine(to: CGPoint(x: 720, y: 170))
page.addQuadCurve(to: CGPoint(x: 766, y: 216), control: CGPoint(x: 766, y: 170))
page.addLine(to: CGPoint(x: 766, y: 741))
page.addLine(to: CGPoint(x: 655, y: 853))
page.addLine(to: CGPoint(x: 284, y: 853))
page.addQuadCurve(to: CGPoint(x: 238, y: 807), control: CGPoint(x: 238, y: 853))
page.addLine(to: CGPoint(x: 238, y: 216))
page.addQuadCurve(to: CGPoint(x: 284, y: 170), control: CGPoint(x: 238, y: 170))
page.closeSubpath()
context.saveGState()
context.setShadow(offset: CGSize(width: 0, height: -16), blur: 28, color: color(0x0f3427, alpha: 0.30))
context.addPath(page)
context.setFillColor(color(0xfffcf2))
context.fillPath()
context.restoreGState()
context.saveGState()
context.addPath(page)
context.clip()
let paperGradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: [
    color(0xfffef8), color(0xf5f3e8)
] as CFArray, locations: [0, 1])!
context.drawLinearGradient(paperGradient,
    start: CGPoint(x: 240, y: 860), end: CGPoint(x: 760, y: 160), options: [])
context.restoreGState()

let fold = CGMutablePath()
fold.move(to: CGPoint(x: 655, y: 853))
fold.addLine(to: CGPoint(x: 655, y: 741))
fold.addLine(to: CGPoint(x: 766, y: 741))
fold.closeSubpath()
context.addPath(fold)
context.setFillColor(color(0xdce5d9))
context.fillPath()
context.move(to: CGPoint(x: 655, y: 853))
context.addLine(to: CGPoint(x: 655, y: 741))
context.addLine(to: CGPoint(x: 766, y: 741))
context.setStrokeColor(color(0xc3d2c3, alpha: 0.75))
context.setLineWidth(3)
context.strokePath()

let font = NSFont(name: "Songti SC", size: 337)
    ?? NSFont.systemFont(ofSize: 337, weight: .medium)
let glyph = NSAttributedString(string: "纸", attributes: [
    .font: font,
    .foregroundColor: NSColor(calibratedRed: 0.19, green: 0.35, blue: 0.29, alpha: 1)
])
let glyphSize = glyph.size()
glyph.draw(at: CGPoint(x: 502 - glyphSize.width / 2, y: 445))

// A small bookmark-like flourish anchors the composition.
context.setLineCap(.round)
context.move(to: CGPoint(x: 354, y: 333))
context.addLine(to: CGPoint(x: 604, y: 333))
context.setStrokeColor(color(0x527565, alpha: 0.72))
context.setLineWidth(13)
context.strokePath()
context.addEllipse(in: CGRect(x: 631, y: 326, width: 15, height: 15))
context.setFillColor(color(0xbe9c5b))
context.fillPath()
context.restoreGState()
NSGraphicsContext.restoreGraphicsState()

guard let png = bitmap.representation(using: .png, properties: [:]) else {
    fatalError("Could not encode icon PNG")
}
try png.write(to: URL(fileURLWithPath: destination), options: .atomic)
print("Wrote \(destination)")
