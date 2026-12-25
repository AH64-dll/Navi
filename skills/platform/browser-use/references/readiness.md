# Page readiness

Ground the wait in the inspected page: completed result text, a populated element, or an explicit empty state. After an action, wait for its new result; navigation completion, a visible container, or a disappearing spinner alone can precede that result.

Keep navigation, wait, and extraction ordered within each tab and within the bash timeout. Use `set -e` to stop extraction on failure. On timeout, inspect once and follow `recovery.md`.

For example, acquire returned lease `L-7tq2mx4k`; inspection identified `[data-result=complete]` and `[data-result=empty]` as completion states. `page-urls.txt` contains links extracted from that site:

```bash
set -e
while IFS= read -r url; do
  tools cloud_browser navigate --lease-id=L-7tq2mx4k --tab-id=1 --url="$url"
  tools cloud_browser wait-for-selector --lease-id=L-7tq2mx4k --tab-id=1 --selector='[data-result=complete], [data-result=empty]' --timeout-ms=10000
  tools cloud_browser read-page --lease-id=L-7tq2mx4k --tab-id=1
done < page-urls.txt
```
