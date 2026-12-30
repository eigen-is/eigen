---
title: "Add a chart to a spreadsheet"
description: "Turn a range of cells into a column, bar, line, area, combo, or pie chart that updates when the cells change."
type: how-to
tags: [sheets, charts, graphs]
related: [sheets/get-started, sheets/export-spreadsheet]
order: 147
updated: 2026-12-30
---

Turn a table of numbers into a chart that floats over the grid. The chart reads its cells, so it changes as soon as you change a value.

## Add a chart

1. Select the cells you want to chart, including the names in the top row and the labels in the left column.
2. Open the **Insert** menu and click **Chart**.

A column chart appears below the cells, and its panel opens on the right. Each column of numbers becomes a series, named by the text above it.

::: video src="/data/about/media/sheets-chart" caption="A cost changes, and its bar in the chart grows."
:::

## Change the chart

Click a chart to select it and open its panel. In the **Chart** section you pick the **Type** (**Bar**, **Column**, **Line**, **Area**, **Combo**, or **Pie**), the **Title**, and where the **Legend** goes.

- **Data range** shows the cells the chart reads, such as `A1:D10`. Type another range and press Enter to chart other cells.
- **Switch rows/columns** makes each row a series instead of each column.

Further down you set the axis titles, the gridlines, and a color for each series. **Data labels**, in the **Series** section, writes each value on the chart. For lines, **Points** puts a dot on each value and **Smooth** draws curves. To change one series on its own, pick it in the **Series** list. A line or an area can have its own **Width** there. **Sketch** sets how rough the chart looks, from **Architect** (clean) to **Cartoonist**.

Click a cell to deselect the chart and close the panel.

## Combine columns, lines, and areas

A combo chart shows some series as columns and others as lines or areas, such as sales as columns with the target as a line.

1. Click the chart, and in the **Chart** section set **Type** to **Combo**. The first half of the series become columns, and the rest lines. **Combo** is gray until the chart has two series.
2. To change one of them, go to the **Series** section and pick it in the **Series** list.
3. Set its **Type** to **Column**, **Line**, or **Area**.

## Add a second axis

Give a series an axis of its own when its numbers are on another scale, such as a percentage beside an amount.

1. Click the chart and go to the **Series** section. If the chart has more than one series, pick one in the **Series** list.
2. Set **Axis** to **Right axis**. Under **All series**, this moves every series.

The new axis appears at the right of the chart. You set its title, **Min**, **Max**, and gridlines under **Right vertical axis**. To go back to one axis, set the series to **Left axis**.

In a bar chart, set the chart's **Type** to **Column** first, and each series gets a **Type** and an **Axis**.

When the cells hold percentages, type **Min** and **Max** as fractions, such as `0.5` for 50%, unless **Stacking** is **100%**.

## Move, resize, and remove a chart

Click a chart to select it. Drag it to move it, or press an arrow key to move it 1 pixel and **Shift** with an arrow key to move it 5 pixels. Drag a corner or edge handle to resize it. Drag the round handle above the chart to rotate it. Press Delete to remove the selected chart.

Right-click a chart for more:

- **Duplicate** puts a copy on top.
- **Order** brings the chart in front of the charts and images it overlaps, or sends it behind them.
- **Download image** saves the chart as an SVG picture.

## Copy a chart

Select a chart, press **Ctrl+C** (Mac: **⌘C**), and paste it with **Ctrl+V** (Mac: **⌘V**).

- **In the same spreadsheet**, the copy reads the same cells as the original, so it changes when they do.
- **In Docs, Slides, Vector, or another spreadsheet**, the chart keeps the numbers it showed when you copied it. You change them with **Edit data**.

Charts come along in the PDF and web page downloads, and in the preview of the file in Drive. In the Excel download, each chart is a chart you can edit in Excel, and in the OpenDocument download one you can edit in LibreOffice.
