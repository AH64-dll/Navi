# Charts

Chart components for pages and images; the rest of the kit is in [components](components.md).

Compare a few things with `BarChart`; one thing over time with `LineChart`; several over time with `Sparklines`; a band per item with `RangeChart`; shares of a whole with `StackedBar` (never a pie); two measures with `DotChart`. Teal carries the data that matters: the line of a `LineChart`, its selected point, a highlighted column, and the pale teal fills of horizontal bars. Other series take shades of ink on a white panel, with values written as text; a line chart draws no gridlines.

| Component | Props |
| --- | --- |
| `BarChart` | `label`, `data: [{label, value, valueLabel?, highlight?, icon?, note?}]`, `max?`, `orientation?`: `columns` or `bars`. Left out, it draws columns for 2 to 5 labels short enough for a phone column and bars otherwise. Bars of values that are all zero or more are rounded pale teal fills (`highlight` does not apply to them), with an optional emoji `icon` and the label written over each and the value then a quieter `note`, such as a share, at the row's end |
| `LineChart` | `label`, `summary?`, `headline?` (a callback from the active point to the heading, such as `Running total: $5,642 by Oct 31 2026`; it replaces the summary and the readout line and follows the point a reader holds or hovers), `xName?` (the chart data's first column heading, such as `Date`), `data: [{x, label, value, valueLabel?}]`, `range?: [min, max]`, `target?: {value, label}`, `xLabels?`; legacy `points: number[]` with `xLabels: string[]` remains supported |
| `Sparklines` | `label`, `series: [{name, values, delta, highlight?}]` |
| `RangeChart` | `label`, `legend?` (default low · now · high in the page's `lang`), `rows: [{label, low, now, high, highlight?}]` with labels up to two lines, `range: [min, max]`, `scaleLabels` |
| `StackedBar` | `label`, `legend?`, `parts: [{label, share}]` in percent |
| `DotChart` | `label`, `summary?`, `points: [{x, y, label?, highlight?}]`, `xRange`, `yRange`, `axisLabels: [left, middle, right]` |

`format` callbacks (`(value) => string`) are available on `BarChart` and `LineChart`.

For `LineChart`, use finite, strictly increasing `x` coordinates and finite values; `null` values preserve missing observations as gaps. Explicit ranges must be finite, ascending, and contain the observations and target. Pages draw the line alone at rest: hovering, or holding and dragging on a phone, selects the nearest point with a dashed guide behind it, and the chart data opens as a table. Image cards show the static chart.
