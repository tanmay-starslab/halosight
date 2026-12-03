/**
 * Pure plot header title/legend selection and right-aligned legend rendering
 * helpers extracted from AnalysisView (Wave-74C Part 2).
 */

export interface CompareLegendPair {
  act: string;
  refLbl: string;
}

export interface TitleLegendSelection {
  title: string;
  legend: CompareLegendPair | null;
}

export interface RightLegendItem {
  text: string;
  color: string;
}

/**
 * Select the longest non-overlapping (title, compare-legend) combination that fits
 * between `plotX` and `rightEdge`. Falls back to the shortest title with no legend
 * if the card is too narrow for even the most compact legend variant.
 */
export function selectTitleAndCompareLegend(
  titleCandidates: ReadonlyArray<string>,
  legendVariants: ReadonlyArray<CompareLegendPair>,
  plotX: number,
  rightEdge: number,
  legendGap: number,
  measureTitle: (title: string) => number,
  measureLegend: (text: string) => number,
  extraLegendPadding = 0,
  minTitleGap = 12,
): TitleLegendSelection {
  const fallbackTitle = titleCandidates[titleCandidates.length - 1] ?? '';
  for (const titleCandidate of titleCandidates) {
    const tw = measureTitle(titleCandidate);
    const availW = rightEdge - (plotX + tw + minTitleGap);
    for (const lv of legendVariants) {
      const totalW =
        measureLegend(lv.act) + legendGap + measureLegend(lv.refLbl) + extraLegendPadding;
      if (totalW <= availW) {
        return { title: titleCandidate, legend: lv };
      }
    }
  }
  return { title: fallbackTitle, legend: null };
}

/** Check whether a right-aligned legend block fits cleanly next to a left-aligned title. */
export function fitsHeaderRightLegend(
  plotX: number,
  titleWidth: number,
  legendTotalWidth: number,
  rightEdge: number,
  minGap = 16,
): boolean {
  return plotX + titleWidth + minGap + legendTotalWidth <= rightEdge;
}

/**
 * Draw a sequence of right-aligned colored legend items from right to left
 * (items[0] is drawn rightmost, items[1] to its left, etc.), restoring textAlign to 'left'.
 */
export function drawRightAlignedLegendItems(
  ctx: CanvasRenderingContext2D,
  items: ReadonlyArray<RightLegendItem>,
  rightEdge: number,
  y: number,
  gap: number,
  font: string,
): void {
  if (items.length === 0) return;
  ctx.font = font;
  ctx.textAlign = 'right';
  let cursorX = rightEdge;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    ctx.fillStyle = item.color;
    ctx.fillText(item.text, cursorX, y);
    if (i + 1 < items.length) {
      cursorX -= ctx.measureText(item.text).width + gap;
    }
  }
  ctx.textAlign = 'left';
}
