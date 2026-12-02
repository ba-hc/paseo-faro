/**
 * Settings → Agents & Alerts → Project memory: the switch, what is remembered and where, and a way
 * to forget one project's memory (a second tap confirms). The memory is a file on this host
 * (`~/.paseo/faro-memory.jsonl`); no model reads it and nothing is sent anywhere.
 */
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { FaroValues } from "../shared/contracts";
import { memoryForgetProject, memoryStats } from "../shared/memory-contracts";
import { useT } from "./i18n";
import { useArmedKey } from "./picker";
import { ago } from "./tokens";

type Patch = (next: Partial<FaroValues>) => void;

/** "12 KB", "1.4 MB". */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function MemorySettings({ values, patch, hostId }: { values: FaroValues; patch: Patch; hostId: string }) {
  const t = useT();
  const toast = useToast();
  const client = useQueryClient();
  const read = useRpc(memoryStats);
  const forget = useRpc(memoryForgetProject);
  const sure = useArmedKey();
  const stats = useQuery({ queryKey: ["faro-memory-stats", hostId], queryFn: () => read({}), staleTime: 15_000, refetchInterval: 120_000, retry: 0 });
  const data = stats.data;

  const wipe = async (root: string, name: string) => {
    // The first tap only arms it: forgetting is permanent.
    if (sure.armed !== root) return sure.arm(root);
    sure.arm(null);
    try {
      const r = await forget({ cwd: root });
      toast.show(t("Forgot {n} from {project}.", { n: r.removed, project: name }));
      await client.invalidateQueries({ queryKey: ["faro-memory-stats", hostId] });
      await client.invalidateQueries({ queryKey: ["faro-memory", hostId] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <SettingsSection title={t("Project memory")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("Remember finished turns")}
          hint={t("What each finished turn asked and found, kept only on this machine, the newest 5,000 (up to 4 MB). Agents of the same project can search it with faro_recall and leave notes with faro_note, and so can you in Recall. No model reads it and nothing is sent anywhere. Off records nothing more and gives new agents no memory tools; what is stored stays until you forget it.")}
          value={values.memory}
          onValueChange={(memory) => patch({ memory })}
        />
        {data && data.total > 0 ? (
          <SettingsRow
            label={t("Remembered")}
            hint={t("Turns: {turns} · Notes and decisions: {notes} · Corrections: {rules} · {size}", { turns: data.kinds.turn, notes: data.kinds.note + data.kinds.decision, rules: data.kinds.rule, size: sizeText(data.bytes) })}
          />
        ) : (
          <SettingsRow label={t("Remembered")} hint={stats.isLoading ? t("Loading…") : t("Nothing remembered yet. Each finished turn adds a line.")} />
        )}
        {(data?.projects ?? []).slice(0, 12).map((p) => (
          <SettingsAction
            key={p.project}
            label={p.name}
            hint={[t("{n} remembered", { n: p.count }), p.last ? t(ago(p.last)) : null].filter(Boolean).join(" · ")}
            actionLabel={sure.armed === p.root ? t("Tap again to forget") : t("Forget this project's memory")}
            onPress={() => void wipe(p.root, p.name)}
          />
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}
