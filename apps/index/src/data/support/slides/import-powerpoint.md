---
title: "Import a PowerPoint or OpenDocument file"
description: "Turn a .pptx or .odp file into a presentation, add its slides to one you already have, or replace that one's slides with them."
type: how-to
tags: [slides, import, powerpoint, pptx, opendocument, odp, libreoffice]
related: [slides/export-slides, slides/add-slides]
order: 100
updated: 2026-12-28
---

Bring a PowerPoint file (`.pptx`) or an OpenDocument file (`.odp`), the format of LibreOffice, into Slides in one of two ways: convert it in Drive into a new presentation, or import its slides into a presentation you already have open. The slides come across with their text, shapes, pictures, charts, and backgrounds.

## Convert a file in Drive

1. Open [Drive](/drive) and find the `.pptx` or `.odp` file.
2. Right-click the file (or open its **⋮** menu) and choose **Convert to Slides**.

Eigen creates a new presentation with the same name in the same folder, and opens it. If something didn't come across, a message counts it first; click **Open** to go to the presentation. The original file stays where it was.

## Import into an open presentation

1. Open the presentation, on the slide you want the new slides to follow.
2. Choose **File → Import…**.
3. Select the file in your Drive and click **Select**, or click **Upload from device** to use a file from your computer.
4. Choose how the slides come in, then click **Import**:
   - **Insert slides** adds the file's slides after the current slide.
   - **Replace all slides** replaces every slide with the file's. Eigen saves a version first, so you can get your slides back from **File → Version history**.

## What comes across

Every slide comes across in the same order, with its [speaker notes](/support/slides/create-and-edit#add-speaker-notes). Charts stay charts whose [data you can edit](/support/slides/insert-content), and a SmartArt graphic becomes separate shapes you can move and edit. A table leaves a box in its place, except in an `.odp` file saved by PowerPoint, where it comes in as a picture.

A cropped picture stays cropped, and the cut-off part is hidden, not removed. See [Crop an image](/support/slides/insert-content#crop-an-image).

Text keeps its formatting, but fonts become Eigen's own: Calibri or Arial shows in Inter, Times New Roman in Source Serif 4, and Courier New in JetBrains Mono.

A converted presentation keeps the [slide size](/support/slides/create-and-edit#change-the-slide-size) of the file, and so does one whose slides you replace. Slides you insert into an open presentation are fitted to its size. After an import, a message counts anything that didn't come across.
