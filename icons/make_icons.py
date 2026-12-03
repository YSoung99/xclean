"""Generate XClean extension PNG icons (16, 32, 48, 128) using macOS AppKit."""
from pathlib import Path
from AppKit import (
    NSBezierPath,
    NSBitmapImageRep,
    NSCalibratedRGBColorSpace,
    NSColor,
    NSGraphicsContext,
    NSGradient,
    NSMakePoint,
    NSMakeRect,
    NSPNGFileType,
    NSRoundLineCapStyle,
)

HERE = Path(__file__).parent


def rgba(hex_color, alpha=1.0):
    h = hex_color.lstrip("#")
    r = int(h[0:2], 16) / 255.0
    g = int(h[2:4], 16) / 255.0
    b = int(h[4:6], 16) / 255.0
    return NSColor.colorWithCalibratedRed_green_blue_alpha_(r, g, b, alpha)


def render_icon(size):
    rep = NSBitmapImageRep.alloc().initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel_(
        None, size, size, 8, 4, True, False, NSCalibratedRGBColorSpace, 0, 0
    )
    ctx = NSGraphicsContext.graphicsContextWithBitmapImageRep_(rep)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.setCurrentContext_(ctx)
    ctx.setShouldAntialias_(True)

    scale = size / 128.0

    def pt(x, y):
        return NSMakePoint(x * scale, size - y * scale)

    # Background rounded squircle
    radius = max(3.5, 28.0 * scale)
    bg_path = NSBezierPath.bezierPathWithRoundedRect_xRadius_yRadius_(
        NSMakeRect(0, 0, size, size), radius, radius
    )
    NSGraphicsContext.saveGraphicsState()
    bg_path.addClip()
    bg_grad = NSGradient.alloc().initWithStartingColor_endingColor_(
        rgba("#1b2028"), rgba("#07080a")
    )
    bg_grad.drawInBezierPath_angle_(bg_path, -45.0)

    # Subtle inner border strictly clipped inside the squircle
    border_inset = 0.5 * max(1.0, scale)
    border_r = max(2.5, radius - border_inset)
    border_path = NSBezierPath.bezierPathWithRoundedRect_xRadius_yRadius_(
        NSMakeRect(border_inset, border_inset, size - 2 * border_inset, size - 2 * border_inset),
        border_r,
        border_r,
    )
    rgba("#ffffff", 0.16).setStroke()
    border_path.setLineWidth_(max(1.0, 2.0 * scale))
    border_path.stroke()
    NSGraphicsContext.restoreGraphicsState()

    # Bold geometric X mark (slightly thickened at small sizes for crispness)
    stroke_w = 2.0 if size <= 16 else (max(2.6, 14.5 * scale) if size <= 32 else 14.5 * scale)
    x_path = NSBezierPath.bezierPath()
    x_path.moveToPoint_(pt(31, 46))
    x_path.lineToPoint_(pt(79, 94))
    x_path.moveToPoint_(pt(79, 46))
    x_path.lineToPoint_(pt(31, 94))
    x_path.setLineWidth_(stroke_w)
    x_path.setLineCapStyle_(NSRoundLineCapStyle)
    rgba("#eff3f4").setStroke()
    x_path.stroke()

    # X Blue 4-point sparkle in the upper-right quadrant
    cx, cy = 96.0, 32.0
    r_spark = 20.0 if size <= 24 else 18.0
    anchors = [
        (cx, cy - r_spark),
        (cx + r_spark, cy),
        (cx, cy + r_spark),
        (cx - r_spark, cy),
    ]
    spark = NSBezierPath.bezierPath()
    spark.moveToPoint_(pt(*anchors[0]))
    for idx in range(4):
        p0 = anchors[idx]
        p2 = anchors[(idx + 1) % 4]
        cp1 = (p0[0] + (cx - p0[0]) * (2.0 / 3.0), p0[1] + (cy - p0[1]) * (2.0 / 3.0))
        cp2 = (p2[0] + (cx - p2[0]) * (2.0 / 3.0), p2[1] + (cy - p2[1]) * (2.0 / 3.0))
        spark.curveToPoint_controlPoint1_controlPoint2_(pt(*p2), pt(*cp1), pt(*cp2))
    spark.closePath()
    spark_grad = NSGradient.alloc().initWithStartingColor_endingColor_(
        rgba("#38bdf8"), rgba("#1d9bf0")
    )
    spark_grad.drawInBezierPath_angle_(spark, -45.0)

    NSGraphicsContext.restoreGraphicsState()
    png_data = rep.representationUsingType_properties_(NSPNGFileType, None)
    out = HERE / f"icon{size}.png"
    png_data.writeToFile_atomically_(str(out), True)
    print("wrote", out.name)


for s in (16, 32, 48, 128):
    render_icon(s)
