/**
 * Picking a project, shared by New thread and Home's main agent: a search field once the list is long,
 * each project by name (git or folder), "No project" where a chat fits, and Add project at the end.
 * Where nothing was picked, the project of the most recent thread on the host stands in.
 */
import { useProject, useWorkspace, useWorkspaces, type ProjectRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { View } from "react-native";
import { openScreen } from "./data";
import { t } from "./i18n";
import { FONT, Ico, MenuItem, type C } from "./kit";
import { inputSize } from "./picker";

/** Projects a menu lists before it offers a search field. */
const SEARCH_FROM = 7;

const visible = (w: PluginWorkspaceSnapshot) => !w.background && !w.archivingAt;
const byActivity = (a: PluginWorkspaceSnapshot, b: PluginWorkspaceSnapshot) =>
  (Date.parse(b.lastPromptAt ?? b.createdAt ?? "") || 0) - (Date.parse(a.lastPromptAt ?? a.createdAt ?? "") || 0);
const NO_WORKSPACE: WorkspaceRef = { kind: "workspace", key: "", hostId: "", id: "" };

/** The project of the most recent thread on this host, else the first project. */
export function useFallbackProject(hostId: string, projects: readonly ProjectRef[]): ProjectRef | null {
  const first = useWorkspaces({ hosts: [hostId], where: visible, orderBy: byActivity })[0] ?? null;
  const pid = useWorkspace(first ?? NO_WORKSPACE, (w) => w.projectId);
  const id = first ? pid : null;
  return projects.find((p) => p.id === id) ?? projects[0] ?? null;
}

/** Whether every word of the query is in the name. */
export const nameMatches = (name: string, query: string): boolean => {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hay = name.toLowerCase();
  return words.every((w) => hay.includes(w));
};

export function ProjectMenu({
  c,
  refs,
  selected,
  onPick,
  allowNone,
  compact,
  onAdd,
}: {
  c: C;
  refs: readonly ProjectRef[];
  selected: string | null;
  onPick: (id: string | null) => void;
  allowNone: boolean;
  compact?: boolean;
  /** Called before Add project opens, so the menu can close. */
  onAdd?: () => void;
}) {
  const [query, setQuery] = useState("");
  const searching = query.trim().length > 0;
  return (
    <View>
      {refs.length >= SEARCH_FROM ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8, height: 34, borderBottomWidth: 1, borderBottomColor: c.border, marginBottom: 4 }}>
          <Ico name="Search" size={14} color={c.foregroundMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            autoFocus={!compact}
            placeholder={t("Search projects")}
            placeholderTextColor={c.foregroundMuted}
            style={{ flex: 1, color: c.foreground, fontSize: inputSize(!!compact, FONT.base), outlineStyle: "none", paddingVertical: 6 } as never}
          />
        </View>
      ) : null}
      <ScrollView style={{ maxHeight: 320 }} keyboardShouldPersistTaps="handled">
        {allowNone && !searching ? <MenuItem c={c} icon="MessageCircle" label={t("No project")} selected={selected == null} onPress={() => onPick(null)} /> : null}
        {refs.map((ref) => (
          <ProjectOption key={ref.key} c={c} projectRef={ref} query={query} selected={selected === ref.id} onPick={onPick} />
        ))}
        {!searching ? (
          <MenuItem
            c={c}
            icon="FolderPlus"
            label={t("Add project")}
            onPress={() => {
              onAdd?.();
              openScreen("project");
            }}
          />
        ) : null}
      </ScrollView>
    </View>
  );
}

function ProjectOption({ c, projectRef, query, selected, onPick }: { c: C; projectRef: ProjectRef; query: string; selected: boolean; onPick: (id: string) => void }) {
  const p = useProject(projectRef, (x) => ({ name: x.displayName, git: x.kind === "git" }), (a, b) => a?.name === b?.name && a?.git === b?.git);
  if (!p || !nameMatches(p.name, query)) return null;
  return <MenuItem c={c} icon={p.git ? "GitBranch" : "Folder"} label={p.name} selected={selected} onPress={() => onPick(projectRef.id)} />;
}
