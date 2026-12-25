# Layouts

Select a structure from the information relationships. Adapt the nearest recipe; component choice does not determine delivery format. [Components](components.md) owns props; [examples](examples.md) provides runnable starting compositions.

| Content | Composition | Design decision |
| --- | --- | --- |
| A subject to inspect | Original image with necessary context outside it | Preserve the details the user is inspecting; no frame is required |
| Product recommendation image | One ProductImage per PNG, with actual photo, short name, optional brand, price, and date | Follow the [product-image limits](shopping.md#product-recommendations); each PNG shows one product |
| Web comparison | Labeled option groups or RecommendationGrid with RecommendationCard; Table or ProductTable for up to three options | Apply [Mobile-first pages](principles.md#mobile-first-pages); use stable option numbers and the attributes that drive the choice |
| Shopping shortlist | ProductCard for the pick, option groups with Facts and Callout content, and ProductTable for up to three products | Lead with the recommendation; keep the comparison and qualifications with each option under [Mobile-first pages](principles.md#mobile-first-pages) |
| Stock or changing metric | Header with current value and timestamp, LineChart or Sparklines, source caption | Show units and time range; use verified series rather than invented history |
| Research brief | Header, grouped Text, evidence groups or chart, sources and caveats | Lead with findings; use imagery only when it explains the subject |
| Itinerary | Groups by day or stage, Rows for stops, Facts for times and costs, real location photos | Make sequence and travel constraints scannable |
| Concept or explanation | Labeled Figure, concise Text, supporting Facts | Use an illustration when it explains relationships; label illustrative imagery |
| Existing document | Original document plus a separate explanation if useful | Preserve signatures, layout, identifiers, and evidentiary content |

For a page, put the first useful result near the top and group supporting detail by the reader's questions. Use progressive disclosure for secondary detail. Show source links and material caveats near the claims they qualify. Static images must expose the information that would otherwise require interaction.

For native documents, use the same hierarchy through headings, spacing, tables, and captions supported by that format. Preserve editability when the user's workflow depends on it. A PDF preserves layout; it does not preserve a page's interactive controls.
