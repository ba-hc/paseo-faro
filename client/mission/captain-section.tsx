import { CaptainCard } from "./captain";
import { useMissionModel } from "./model";

export function MissionCaptain() {
  const m = useMissionModel();
  return (
    <CaptainCard
      c={m.c}
      compact={m.layout.compact}
      touch={m.touch}
      captain={m.captain}
      captainKeys={m.captainKeys}
      status={m.status}
      captainWorking={m.captainWorking}
      busy={m.busy}
      draft={m.draft}
      fresh={m.fresh}
      tasteKeys={m.tasteGroups.map((g) => String(g.key))}
      orders={m.orders}
      briefOn={m.briefOn}
      briefOpen={m.prefs.brief}
      skip={m.skip}
      resolved={m.resolved}
      crewCount={m.crewCount}
      inputRef={m.inputRef}
      crewRef={m.crewRef}
      resolvedRef={m.resolvedRef}
      navigation={m.navigation}
      onSetDraft={m.setDraft}
      onFocusCaptain={m.openCaptain}
      onOpenContract={() => void m.openContract()}
      onToggleFresh={() => m.setFresh((v) => !v)}
      onSubmit={() => void m.submit()}
      onToggleBrief={() => m.setPrefs({ brief: !m.prefs.brief })}
      onHoverBrief={m.setHoverId}
      onOpenBriefCard={(ref, anchor) => m.peeks.api.openFor({ key: `brief:${ref.key}`, ref, kind: "ask", anchor })}
      onOpenResolved={() => m.setResolvedOpen(true)}
      onOpenCrew={(rule) => {
        m.setCrewLine(rule);
        m.setCrewOpen(true);
      }}
    />
  );
}
