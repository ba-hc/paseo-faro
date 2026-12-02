import { Icon } from "@getpaseo/plugin/client/ui";
import { useRef } from "react";
import { ScrollView, Text, View } from "react-native";
import type { HomeProject } from "../logic";
import { Search } from "../picker";
import { Popover } from "../popover";
import { useT } from "../i18n";
import { SANS, type Colors } from "../tokens";
import { Loading } from "../ui";
import { ComposerChip, MenuHeader, MenuRow, MenuRule, ProjectInitial } from "./Chips";

/** With more projects than this, the list gets a search field. */
const SEARCH_FROM = 8;

/**
 * Where a launch runs, as one chip in the composer's row: the project's initial and name (or "No
 * project" for a council, or "New repo" for a new project). It opens the project list, with a
 * worktree for this task and "New project…" under it, the way the prototype's where-picker does.
 */
export function WherePicker({
  c,
  compact,
  newProject,
  council,
  councilInProject,
  project,
  projects,
  matching,
  loading,
  isGit,
  isolate,
  projectsDir,
  where,
  open,
  onToggle,
  onClose,
  query,
  onQuery,
  onChoose,
  onNoProject,
  onIsolate,
  onNewProject,
}: {
  c: Colors;
  compact: boolean;
  /** A new project is being set up: the chip says so, and a pick goes back to Project. */
  newProject: boolean;
  council: boolean;
  /** A council reads the chosen project only when this is on. */
  councilInProject: boolean;
  project: HomeProject | null;
  projects: readonly HomeProject[];
  /** Every project matching the search. */
  matching: readonly HomeProject[];
  loading: boolean;
  isGit: boolean;
  /** This task gets its own worktree. */
  isolate: boolean;
  projectsDir: string;
  /** The full path it runs in, for screen readers. */
  where: string;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  query: string;
  onQuery: (q: string) => void;
  onChoose: (projectId: string) => void;
  onNoProject: () => void;
  onIsolate: () => void;
  onNewProject: () => void;
}) {
  const t = useT();
  const anchor = useRef<unknown>(null);
  const inProject = !council || councilInProject;
  const name = project?.projectDisplayName ?? null;
  return (
    <>
      <ComposerChip c={c} anchor={anchor} open={open} onPress={onToggle} label={t("Where it runs: {where}. Change", { where })}>
        {newProject ? (
          <>
            <Icon name="FolderPlus" size={15} color={c.foregroundMuted} />
            <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>
              {t("New repo")}
            </Text>
            <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12.5, fontFamily: SANS, flexShrink: 1 }}>
              {projectsDir}
            </Text>
          </>
        ) : inProject && name ? (
          <>
            <ProjectInitial name={name} />
            <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500", fontFamily: SANS, flexShrink: 1 }}>
              {name}
            </Text>
            {isolate && isGit && !council ? <Icon name="GitBranch" size={12} color={c.accent} /> : null}
          </>
        ) : (
          <>
            <Icon name={council ? "MessageCircle" : "Folder"} size={15} color={c.foregroundMuted} />
            <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12.5, fontWeight: "500", fontFamily: SANS }}>
              {council ? t("No project") : loading ? t("Projects") : t("Pick a project")}
            </Text>
          </>
        )}
      </ComposerChip>

      <Popover c={c} open={open} onClose={onClose} anchor={anchor} width={280} maxHeight={440} compact={compact} label={t("Projects")}>
        <View style={{ padding: 6, flexShrink: 1, minHeight: 0 }}>
          <MenuHeader c={c} title={t("Projects")} note={projects.length > 0 ? String(projects.length) : null} />
          {projects.length >= SEARCH_FROM ? (
            <View style={{ paddingHorizontal: 2, paddingBottom: 4 }}>
              <Search
                c={c}
                value={query}
                onChange={onQuery}
                placeholder="Search projects"
                onSubmit={() => {
                  if (matching[0]) onChoose(matching[0].projectId);
                }}
              />
            </View>
          ) : null}
          <ScrollView style={{ flexShrink: 1, maxHeight: 280 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            {council ? (
              <MenuRow c={c} lead={<Icon name="MessageCircle" size={14} color={c.foregroundMuted} />} label={t("No project")} selected={!councilInProject} onPress={onNoProject} />
            ) : null}
            {loading && projects.length === 0 ? (
              <View style={{ paddingVertical: 10, alignItems: "center" }}>
                <Loading c={c} />
              </View>
            ) : projects.length === 0 ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 12.5, paddingHorizontal: 8, paddingVertical: 8, fontFamily: SANS }}>{t("No projects on this host.")}</Text>
            ) : matching.length === 0 ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 12.5, paddingHorizontal: 8, paddingVertical: 8, fontFamily: SANS }}>{t("No project matches.")}</Text>
            ) : (
              matching.map((p) => (
                <MenuRow
                  key={p.projectId}
                  c={c}
                  lead={<ProjectInitial name={p.projectDisplayName} />}
                  label={p.projectDisplayName}
                  selected={!newProject && inProject && p.projectId === project?.projectId}
                  accessibilityLabel={t("Use {name}", { name: p.projectDisplayName })}
                  onPress={() => onChoose(p.projectId)}
                />
              ))
            )}
          </ScrollView>
          {council ? null : (
            <>
              <MenuRule c={c} />
              {!newProject && isGit && project ? (
                <MenuRow
                  c={c}
                  lead={<Icon name="GitBranch" size={14} color={isolate ? c.accent : c.foregroundMuted} />}
                  label={t("New worktree")}
                  hint={isolate ? null : t("isolated")}
                  selected={isolate}
                  accessibilityLabel={t("Use a worktree")}
                  onPress={onIsolate}
                />
              ) : null}
              <MenuRow c={c} lead={<Icon name="Plus" size={14} color={c.foregroundMuted} />} label={t("New project…")} selected={newProject} onPress={onNewProject} />
            </>
          )}
        </View>
      </Popover>
    </>
  );
}
