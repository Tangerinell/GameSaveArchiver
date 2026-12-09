"""Generate the GameSave Archiver app icon.

The icon mirrors the in-app brand mark: a purple rounded square with the white
archive glyph used in the sidebar.

Run from the repository root:
    python scripts/generate-icon.py

The script writes `app-icon.png` (1024x1024, transparent corners). Feed that file to
`npm run tauri icon app-icon.png` to regenerate every platform icon.
"""

from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw

S = 4  # supersampling factor
SIZE = 1024
CANVAS = SIZE * S
CORNER = 224
BACKGROUND = (113, 88, 232, 255)  # same purple as the sidebar brand mark


def rounded_mask() -> Image.Image:
    mask = Image.new("L", (CANVAS, CANVAS), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        (0, 0, CANVAS - 1, CANVAS - 1), radius=CORNER * S, fill=255
    )
    return mask


def arc_points(
    center: tuple[float, float],
    radius: float,
    start_degrees: float,
    end_degrees: float,
    steps: int = 16,
) -> list[tuple[float, float]]:
    points = []
    for step in range(steps + 1):
        angle = math.radians(
            start_degrees + (end_degrees - start_degrees) * step / steps
        )
        points.append(
            (
                center[0] + radius * math.cos(angle),
                center[1] + radius * math.sin(angle),
            )
        )
    return points


def draw_archive(draw: ImageDraw.ImageDraw) -> None:
    white = (255, 255, 255, 255)

    # Glyph box: scale the 24x24 lucide "archive" grid into the icon.
    grid = 620 * S
    origin = (CANVAS - grid) / 2
    unit = grid / 24
    stroke = round(2.2 * unit)
    cap = stroke / 2

    def point(x: float, y: float) -> tuple[float, float]:
        return (origin + x * unit, origin + y * unit)

    # Lid.
    draw.rounded_rectangle(
        (*point(2, 3), *point(22, 8)),
        radius=round(unit),
        fill=white,
    )

    # Body with rounded bottom corners.
    bottom_left = point(6, 19)
    bottom_right = point(18, 19)
    outline = [
        point(4, 8),
        *arc_points(bottom_left, 2 * unit, 180, 90),
        *arc_points(bottom_right, 2 * unit, 90, 0),
        point(20, 8),
    ]
    draw.line(outline, fill=white, width=stroke, joint="curve")
    for vertex in outline:
        draw.ellipse(
            (
                vertex[0] - cap,
                vertex[1] - cap,
                vertex[0] + cap,
                vertex[1] + cap,
            ),
            fill=white,
        )

    # Small handle inside the body.
    draw.line(
        (point(10, 12), point(14, 12)),
        fill=white,
        width=stroke,
    )
    for x in (10, 14):
        center = point(x, 12)
        draw.ellipse(
            (center[0] - cap, center[1] - cap, center[0] + cap, center[1] + cap),
            fill=white,
        )


def main() -> None:
    icon = Image.new("RGBA", (CANVAS, CANVAS), BACKGROUND)
    draw_archive(ImageDraw.Draw(icon))
    icon.putalpha(rounded_mask())
    icon = icon.resize((SIZE, SIZE), Image.LANCZOS)

    output = Path(__file__).resolve().parent.parent / "app-icon.png"
    icon.save(output)
    print(f"Wrote {output}")


if __name__ == "__main__":
    main()
