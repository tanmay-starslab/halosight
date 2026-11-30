/** Which parts of a hover tooltip are shown. Kept DOM-free so it can be unit tested. */
export interface TooltipSlotSettings {
  tooltipShowShortcuts: boolean;
  tooltipShowDetails: boolean;
  tooltipShowPhysics: boolean;
}

export interface TooltipSlotPayload {
  title: string;
  body: string;
  shortcut: string;
  physics: string;
}

export function tooltipSlots(settings: TooltipSlotSettings, payload: TooltipSlotPayload) {
  const title = payload.title.length > 0;
  return {
    title,
    shortcut: settings.tooltipShowShortcuts && payload.shortcut.length > 0,
    // A tooltip with no title still shows its body, otherwise it would go silent.
    body: (settings.tooltipShowDetails || !title) && payload.body.length > 0,
    physics: settings.tooltipShowPhysics && payload.physics.length > 0,
  };
}
