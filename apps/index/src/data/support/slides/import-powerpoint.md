---
title: "Import a PowerPoint presentation"
description: "Turn a .pptx file into a presentation, add its slides to one you already have, or replace that one's slides with them."
type: how-to
tags: [slides, import, powerpoint, pptx]
related: [slides/export-slides, slides/add-slides]
order: 100
updated: 2026-12-03
---

You can bring a PowerPoint file (`.pptx`) into Slides in two ways: convert it in Drive into a new presentation, or import its slides into a presentation you already have open. Its slides come across with their text, shapes, pictures, charts, SmartArt graphics, and backgrounds.

## Convert a PowerPoint file in Drive

1. Open [Drive](/drive) and find the `.pptx` file.
2. Right-click the file (or open the **⋮** menu) and choose **Convert to Slides**.

Eigen creates a new presentation in the same folder, with the same name as the PowerPoint file, and opens it in Slides. The original `.pptx` file stays in place.

## Import into an open presentation

1. Open the presentation in Slides, on the slide you want the new slides to follow.
2. Click **File** in the toolbar, then **Import…**.
3. In the **Import pptx file** dialog, select the `.pptx` file in your Drive and click **Select**. To use a file from your computer instead, click **Upload from device**.
4. Choose how the slides come in, then click **Import**:
   - **Insert slides** adds the file's slides after the current slide. Your own slides stay as they were.
   - **Replace all slides** replaces every slide with the file's. Eigen saves a version first, so you can get your slides back from **File → Version history**.

The file's pictures count toward your drive's storage. If they don't fit in the space left, the import stops and the presentation stays as it was.

## What comes across

Every slide comes across in the same order, hidden slides included. Charts stay charts whose [data you can edit](/support/slides/insert-content), and a SmartArt graphic becomes separate shapes you can move and edit. A logo or border on the slide master shows on every slide, as in PowerPoint.

Text keeps its formatting, but fonts become Eigen's own: Calibri or Arial shows in Inter, Times New Roman in Source Serif 4, and Courier New in JetBrains Mono.

A converted presentation becomes **Widescreen 16:9** or **Standard 4:3**, whichever is closer to the file. Slides you insert into an open presentation are fitted to its size.

## What doesn't come across

After an import into an open presentation, a message counts what didn't come across.

- A table or an embedded object becomes a box that says what was there, so you can rebuild it.
- An area, scatter, doughnut, or combo chart, and some SmartArt graphics, become a box with their title or text.
- Shadows, glows, 3-D effects, speaker notes, animations, and transitions are left out.

A password-protected file can't be imported, and neither can a macro-enabled presentation (`.pptm`), a template, or a slideshow file. Open it in PowerPoint, save it as a `.pptx` without a password, and import it again.
