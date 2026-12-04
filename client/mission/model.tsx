import { createContext, useContext } from "react";
import type { MissionModel } from "./use-mission-model";

export const MissionModelContext = createContext<MissionModel | null>(null);

export function useMissionModel(): MissionModel {
  const model = useContext(MissionModelContext);
  if (!model) throw new Error("MissionModelContext is missing");
  return model;
}
