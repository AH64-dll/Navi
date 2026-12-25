interface QrDisplayProps {
  svg: string;
  alt: string;
}

function toImageSource(svgOrUrl: string): string {
  const trimmed = svgOrUrl.trim();
  if (
    trimmed.startsWith("data:") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://")
  ) {
    return trimmed;
  }
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(trimmed)}`;
}

export function QrDisplay({ svg, alt }: QrDisplayProps) {
  if (!svg.trim()) {
    return null;
  }

  return (
    <div className="qr-frame">
      <img src={toImageSource(svg)} alt={alt} className="qr-image" />
    </div>
  );
}
