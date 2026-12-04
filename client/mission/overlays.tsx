import { CrewSheet, ResolvedSheet } from "../crew";
import { LinkPopover } from "../mission-link";
import { MissionPeekOverlay } from "../mission-peek";
import { UndoToast } from "../undo";
import { KeyHint } from "./board";
import { UndoBar } from "./helpers";
import { useMissionModel } from "./model";

export function MissionOverlays() {
  const m = useMissionModel();
  const { c } = m;
  const label = m.undoable.label;
  return (
    <>
      {m.kbId && !m.touch ? <KeyHint c={c} board={m.layoutPref === "board"} bottom={label ? 76 : 20} /> : null}
      {label ? <UndoBar c={c} label={label} due={m.undoable.due} onUndo={m.undoable.undo} /> : null}
      <UndoToast c={c} bottom={label ? 76 : 20} />
      <MissionPeekOverlay peeks={m.peeks} c={c} rootRef={m.rootRef} touch={m.touch} compact={m.layout.compact} hostId={m.host.id} prs={m.prs} onOpen={m.actions.open} onArchive={m.actions.archive} />
      <CrewSheet c={c} open={m.crewOpen} onClose={() => m.setCrewOpen(false)} anchor={m.crewRef} compact={m.layout.compact} hostId={m.host.id} projects={m.crewProjects} start={m.crewStart} prefill={m.crewLine} />
      <ResolvedSheet c={c} open={m.resolvedOpen} onClose={() => m.setResolvedOpen(false)} anchor={m.resolvedRef} compact={m.layout.compact} hostId={m.host.id} />
      <LinkPopover c={c} agent={m.linkFor} anchor={m.linkAnchor} compact={m.layout.compact} onClose={() => m.setLinkFor(null)} onLinked={() => void m.refreshLinks()} />
    </>
  );
}
