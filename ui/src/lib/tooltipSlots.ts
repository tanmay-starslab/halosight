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
  /** Parsed from a native title= attribute; its body is data, not a description. */
  native?: boolean;
}

export function tooltipSlots(settings: TooltipSlotSettings, payload: TooltipSlotPayload) {
  const title = payload.title.length > 0;
  return {
    title,
    shortcut: settings.tooltipShowShortcuts && payload.shortcut.length > 0,
    // Only explicit data-tip descriptions are optional; native titles carry values
    // (object names, hosts, hashes), and a title-less tooltip must not go silent.
    body: (settings.tooltipShowDetails || payload.native === true || !title) && payload.body.length > 0,
    physics: settings.tooltipShowPhysics && payload.physics.length > 0,
  };
}
