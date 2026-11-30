---
title: "Style shapes, lines, text, and images"
description: "A reference for every section of the properties panel in Vector: transform, text, image, fill, stroke, shape, sketch, and appearance."
type: reference
category: Editing
tags: [vector, styling, fill, stroke, colors, text]
related: [vector/draw-shapes-and-text, vector/connect-with-arrows, vector/arrange-and-align]
order: 50
updated: 2026-11-30
---

Select an object in a drawing and the panel on the right fills with its style controls. The sections change to match what you picked: a shape has a fill, an arrow does not, text has its own typography rows. This page lists every section, in the order it appears, and what each control does.

The panel groups the same fields whether you select one object or several. When a value differs across your selection, the control shows a dash until you set it.

## Transform

Position, size, and rotation. Shown for any selection.

| Control | What it does |
|---|---|
| **X**, **Y** | The object's position on the canvas |
| **W**, **H** | Width and height |
| **Keep aspect ratio** | Locks width and height together while you resize |
| **Angle** | Rotation in degrees |

## Text

Shown for text boxes and for the shapes that hold text: rectangles, diamonds, ellipses, pie slices, and closed freeform shapes from an imported file. **Convert to shapes** on a pie chart makes the pie slices. It styles the text itself. The box or shape behind the text uses the **Fill** and **Stroke** sections below.

| Control | What it does |
|---|---|
| **Font** | The typeface |
| **Size** | Text size in whole pixels, from 8 to 200 |
| **Color** | Text color |
| **Style** | **Bold**, **Italic**, **Underline**, and **Strikethrough** toggles |
| **Align** | Horizontal alignment: left, center, right, or justify |
| **Vertical** | Vertical alignment: top, middle, or bottom |

## Spacing

Shown with the **Text** section.

| Control | What it does |
|---|---|
| **Letter** | Letter spacing in pixels |
| **Line** | Line height |
| **Padding** | The gap between the text and the edge of its box or shape |

## Image

Shown only for image objects.

| Control | What it does |
|---|---|
| **Fit** | How the picture fills its box: **Stretch**, **Fit**, or **Fill** |

## Fill

The color inside a shape. Shown for shapes, text, and charts, and for a line or drawing whose path is closed. Arrows, images, and open lines have no fill.

| Control | What it does |
|---|---|
| Color swatch | Fills the object with a solid color or a gradient between two colors. Choose **None** for no fill. |
| **Style** | How the fill is drawn: **Solid**, **Hachure**, **Cross-hatch**, or **Zigzag** |

## Stroke

The object's outline. Shown for any selection, because every object is drawn with a stroke.

| Control | What it does |
|---|---|
| **Color** | Outline color. On shapes, text, images, and charts you can set it to **None**. A line or arrow is its stroke, so it always keeps a color. |
| **Width** | Line thickness in pixels. Type any number, such as 1.5 |
| **Style** | **Solid**, **Dashed**, or **Dotted**. Not shown for freehand drawings. |

## Shape

How corners and joins are drawn. Shown when the selected object has either control.

| Control | What it does |
|---|---|
| **Corners** | Corner treatment for boxes: **Straight**, **Curved**, or **Round** |
| **Edges** | How a line bends at each point: **Sharp** or **Rounded** |

## Sketch

The hand-drawn look every object is painted with.

| Control | What it does |
|---|---|
| **Style** | How rough the strokes look: **Architect** (clean), **Artist**, or **Cartoonist** (roughest) |

## Appearance

| Control | What it does |
|---|---|
| **Opacity** | How see-through the object is, from 0 to 100 |

## Arrange and align

The **Arrange** buttons change stacking order, and **Align** appears when you select two or more objects. See [Arrange and align objects](/support/vector/arrange-and-align).

## Which sections appear

Sections show only where they mean something for the object you picked.

| Section | Shown for |
|---|---|
| **Transform**, **Stroke**, **Sketch**, **Appearance** | Every object |
| **Fill** | Shapes, text, and charts, plus a closed line or drawing |
| **Axes and gridlines** | Charts other than pie charts, which have no axes |
| **Labels** | Charts |
| **Text**, **Spacing** | Text boxes, rectangles, diamonds, ellipses, pie slices, and closed freeform shapes from an imported file |
| **Image** | Images |
| **Shape** (**Corners**) | Rectangles, diamonds, text, images, and charts |
| **Shape** (**Edges**) | Lines |

With only charts selected, **Fill** and **Stroke** are titled **Background** and **Border**. See [Draw shapes and text](/support/vector/draw-shapes-and-text) for a chart's own sections.

## Nothing selected

With nothing selected, the panel is titled **Canvas** and shows a single **Background** section. Its **Color** row sets the drawing's background color, or **None** for a transparent canvas.
