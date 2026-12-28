---
title: "Insert and edit equations"
description: "Add a math equation to a document, write it in LaTeX or pick symbols from menus, and show it inline or on its own line."
type: how-to
category: Basics
tags: [docs, equations, math, latex, editor]
related: [docs/images-and-tables, docs/export, docs/comments]
order: 56
updated: 2026-12-28
---

Put math in a document, from a quick x² in a sentence to a formula on a line of its own. You write each equation in LaTeX, the notation most math tools use, and a preview shows how it looks as you type.

## Insert an equation

1. Place your cursor where the equation should go.
2. Choose **Insert → Equation**. The **Equation** panel opens on the right, with the cursor in its **LaTeX** field.
3. Type the equation, for example `x^2 + y^2 = r^2`. The preview at the top of the panel draws it as you type.
4. Press **Cmd+Enter** (**Ctrl+Enter** on Windows and Linux), or click outside the field, to save it.

Press **Escape** to throw away what you typed since the last save.

::: grid columns="1"
![An equation selected, with its LaTeX in the panel beside it](/data/about/media/docs-still-equation.webp)
:::

## Write LaTeX

Eigen reads the common LaTeX math commands: `\frac{a}{b}` for a fraction, `\sqrt{x}` for a root, `x_i` and `x^2` for scripts, `\sum`, `\int`, and Greek letters such as `\alpha`.

Type a command's name and a space, and Eigen adds the braces it needs: `\frac` and a space becomes `\frac{}{}`, with the cursor in the first pair.

If the LaTeX has a mistake, the field turns red and a message under it says what's wrong. The equation saves once you fix it.

## Pick symbols from the menus

The five buttons above the **LaTeX** field each open a grid of symbols: **Greek letters**, **Miscellaneous operations**, **Relations**, **Math operations**, and **Arrows**. Click a symbol to add it at the cursor.

## Show an equation on its own line

An equation sits in the line of text. To give it a centered line of its own, right-click it and choose **Style** → **On its own line**. Choose **In line with text** to put it back.

## Change or remove an equation

Click an equation to open its panel, and edit its LaTeX. Drag an equation to move it. To remove it, select it and press Backspace or Delete.

To comment on an equation, right-click it and choose **Add comment**. See [Comment and discuss](/support/docs/comments).

## Paste equations

Copy an equation from Word for the web, or from a web page that shows math, and paste it into a document. It comes in as an equation you can edit. An equation copied from one Eigen document to another stays an equation too. To bring in the equations of a Word or OpenDocument file, [import the file](/support/docs/import-word).

A Word download turns each equation into a Word equation, an OpenDocument download into one LibreOffice can edit, and a PDF or web page download draws it. See [Export a document](/support/docs/export).
