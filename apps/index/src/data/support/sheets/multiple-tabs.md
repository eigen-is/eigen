---
title: "Work with multiple sheet tabs"
description: "Add, rename, reorder, and switch between sheet tabs to organize your spreadsheet into separate sections."
type: how-to
tags: [sheets, tabs, sheets-tabs, rename, reorder]
related: [sheets/create-and-edit]
order: 100
updated: 2026-12-18
---

A spreadsheet can hold as many sheets as you need, each with its own tab along the bottom of the editor. Add, rename, reorder, and color them to keep your data organized.

## Add and switch sheets

Click the **+** button at the left of the tab bar. The new sheet is added at the end.

Click a tab to switch to that sheet. To see all sheets at once, click the grid icon next to the **+** button and pick one from the list.

## Rename a sheet

Double-click a tab, type the new name, and press **Enter**. Press **Esc** to keep the old name. If Sheets refuses a name, for example one another tab already has, it keeps the old name and says why.

Formulas that name the sheet follow the new name. Links to it and drop-down lists that take their options from it do not. Edit the link, or open the rule in **Data → Data validation**, and pick the cells again.

## The tab menu

Click the **⌄** arrow on a tab for more:

- **Duplicate** puts a copy of the sheet next to it. The copy starts without comments.
- **Change color** adds a stripe of color along the bottom of the tab. **Reset color** clears it.
- **Hide** takes the tab off the bar. To show it again, open **View → Hidden sheets** and click its name.
- **Move left** and **Move right** shift the tab one place. You can also drag a tab to a new position.
- **Delete** removes the sheet after you confirm in the **Delete sheet?** dialog.

<div class="eigen-callout">

Formulas on other sheets that name a deleted sheet show `#REF!`, and drop-down lists and links that name it stop working. **Undo** brings them back, until someone else edits the spreadsheet.

</div>
