import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { View } from "react-native";
import { MissionCtx } from "../mission-peek";
import { MissionBody } from "./body";
import { MissionHeader } from "./header";
import type { MissionMath } from "./math";
import { MissionModelContext } from "./model";
import { useMissionModel } from "./use-mission-model";
import { MissionOverlays } from "./overlays";
import { FaroFeeds } from "../inbox";

export function MissionScreenView(props: PluginScreenProps & { math: MissionMath }) {
  const model = useMissionModel(props);
  return (
    <MissionModelContext.Provider value={model}>
      <MissionCtx.Provider value={model.missionCtx}>
        <View ref={model.rootRef} testID="faro-mission" style={{ flex: 1, backgroundColor: "transparent" }}>
          <FaroFeeds />
          <MissionHeader />
          <MissionBody />
          <MissionOverlays />
        </View>
      </MissionCtx.Provider>
    </MissionModelContext.Provider>
  );
}
