---
title: "Select, arrange, and align objects"
description: "Select objects on a Vector canvas, move and resize them, set exact positions, change the stacking order, and line them up."
type: how-to
category: Editing
tags: [vector, selection, align, arrange, layers]
related: [vector/draw-shapes-and-text, vector/style-objects, vector/zoom-pan-and-shortcuts]
order: 40
updated: 2026-12-24
---

Once you have a few objects on a drawing, place them exactly: select them, move them into position, stack them in the right order, and line them up.

## Select objects

With the **Select** tool active:

- **Click** an object to select it.
- **Shift-click** another object to add it to the selection, or to take it out.
- **Drag on an empty part of the canvas** to select every object the box covers.
- Press **⌘A** (Mac) or **Ctrl+A** (Windows) to select every object on the drawing, and **Esc** to clear the selection.

## Move, resize, and rotate

- **Move**: drag the selection. Press an arrow key to move it one pixel, or **Shift** and an arrow key for five.
- **Resize**: drag a corner or edge handle.
- **Rotate**: drag the rotation handle above the selection.

As you drag near another object, guide lines show when edges or centers line up, and the object snaps onto them.

For exact values, type in the **X**, **Y**, **W**, **H**, and **Angle** fields in the **Transform** section of the properties panel. Tick **Keep aspect ratio** to keep width and height in proportion.

## Duplicate, copy, and delete

- **Duplicate**: press **⌘D** (Mac) or **Ctrl+D** (Windows).
- **Copy**, **cut**, and **paste** with **⌘C**, **⌘X**, and **⌘V** (**Ctrl** on Windows). You can paste into another Vector drawing too.
- **Delete**: press **Delete** or **Backspace**.

## Change the stacking order

Newer objects sit in front of older ones. To reorder the selection, use the **Arrange** section of the properties panel, or **Order** in the right-click menu:

- **Bring to front** (**⌘⇧]**): move it above everything.
- **Bring forward** (**⌘]**): move it up one step.
- **Send backward** (**⌘[**): move it down one step.
- **Send to back** (**⌘⇧[**): move it below everything.

Use **Ctrl** in place of **⌘** on Windows.

## Align and distribute

Select two or more objects and an **Align** section appears in the properties panel:

- **Align left**, **Align horizontal center**, **Align right**, **Align top**, **Align vertical center**, and **Align bottom** line the objects up along an edge or their centers.
- **Match width** and **Match height** give every selected object the same size in that direction.
- **Distribute horizontally** and **Distribute vertically** spread three or more objects out with equal gaps.

## Flip or reset an image

Right-click an image and choose **Flip horizontally** or **Flip vertically** to mirror it. With several images selected, each one flips in its own place.

To see the whole picture again after a crop, or to give a stretched picture its own proportions back, choose **Reset image**. The image keeps its width, its height follows the picture, and its middle stays in place. The same buttons are in the **Image** section of the properties panel.

## The right-click menu

Right-click an object for **Cut**, **Copy**, **Paste**, **Duplicate**, **Order**, **Add comment**, and **Delete**, and on an image **Crop image**, the flips, and **Reset image**.

To save part of a drawing as a picture, select it, right-click, and choose **Download image**. It saves the selection as an SVG picture with a transparent background. On an image, **Download original image** saves the image file at its full size.

For the full list of keyboard shortcuts, see [Zoom, pan, find, and keyboard shortcuts](/support/vector/zoom-pan-and-shortcuts).
