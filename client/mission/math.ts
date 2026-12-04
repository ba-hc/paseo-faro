/** The pure layout math Mission Control keeps in its entry point (tests/mission-port.test.mjs). */
export type MissionMath = {
  NEED_MIN: number;
  NEED_GAP: number;
  WIDE_MIN: number;
  gridColumns: (width: number, min?: number, gap?: number) => number;
  gridCell: (width: number, cols: number, gap?: number) => number;
  slashFocuses: (k: { key: string; mod: boolean; alt: boolean; typing: boolean; dialog: boolean; repeat: boolean }) => boolean;
  boxShows: (box: { x: number; y: number; w: number; h: number } | null, viewW: number, viewH: number) => boolean;
};
