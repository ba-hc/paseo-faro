import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import type { HomeProject } from "../logic";
import { Search } from "../picker";
import { Fold } from "../motion";
import { useT } from "../i18n";
import { R, SANS, alpha, type Colors, type Hover } from "../tokens";
import { Chip, Loading, useEase } from "../ui";

/**
 * Which project a launch uses: the recent ones as chips (plus "No project" for a council), and
 * the searchable list of all of them behind "All projects".
 */
export function ProjectSelector({
  c,
  council,
  needsProject,
  councilInProject,
  project,
  projects,
  shownProjects,
  allProjects,
  loading,
  showAll,
  query,
  onQuery,
  onToggleAll,
  onChoose,
  onNoProject,
}: {
  c: Colors;
  council: boolean;
  needsProject: boolean;
  /** A council reads the chosen project only when this is on. */
  councilInProject: boolean;
  project: HomeProject | null;
  projects: readonly HomeProject[];
  /** The recent few, shown as chips. */
  shownProjects: readonly HomeProject[];
  /** Every project matching the search. */
  allProjects: readonly HomeProject[];
  loading: boolean;
  showAll: boolean;
  query: string;
  onQuery: (q: string) => void;
  onToggleAll: () => void;
  /** `fromList`: picked in the full list, which then closes. */
  onChoose: (projectId: string, fromList: boolean) => void;
  onNoProject: () => void;
}) {
  const t = useT();
  const ease = useEase("background-color, transform", 120);
  return (
    <>
      {council ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          <Chip c={c} flat icon="MessageCircle" label={t("No project")} active={!councilInProject} onPress={onNoProject} />
          {shownProjects.map((p) => (
            <Chip
              key={p.projectId}
              c={c}
              flat
              icon="Folder"
              label={p.projectDisplayName}
              active={councilInProject && p.projectId === project?.projectId}
              onPress={() => onChoose(p.projectId, false)}
              accessibilityLabel={t("Council reads {name}", { name: p.projectDisplayName })}
            />
          ))}
          {projects.length > shownProjects.length ? (
            <Chip c={c} flat icon="FolderSearch" label={t("All projects ({count})", { count: projects.length })} active={showAll} onPress={onToggleAll} />
          ) : null}
        </ScrollView>
      ) : null}

      {needsProject ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {loading && projects.length === 0 ? (
            <Loading c={c} />
          ) : projects.length === 0 ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: SANS }}>{t("No projects on this host.")}</Text>
          ) : (
            <>
              {shownProjects.map((p) => (
                <Chip
                  key={p.projectId}
                  c={c}
                  flat
                  icon="Folder"
                  label={p.projectDisplayName}
                  active={p.projectId === project?.projectId}
                  onPress={() => onChoose(p.projectId, false)}
                />
              ))}
              {projects.length > shownProjects.length ? (
                <Chip c={c} flat icon="FolderSearch" label={t("All projects ({count})", { count: projects.length })} active={showAll} onPress={onToggleAll} />
              ) : null}
            </>
          )}
        </ScrollView>
      ) : null}

      {/* The composer's gap is 10: the list folds open below the chips with it. */}
      <Fold open={showAll && (needsProject || council)} gap={10}>
        <View style={{ gap: 4 }}>
          <Search
            c={c}
            value={query}
            onChange={onQuery}
            placeholder="Search projects"
            onSubmit={() => {
              if (allProjects[0]) onChoose(allProjects[0].projectId, true);
            }}
          />
          <ScrollView style={{ maxHeight: 220 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
            {allProjects.length === 0 ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 12, padding: 8, fontFamily: SANS }}>{t("No project matches.")}</Text>
            ) : (
              allProjects.map((p) => {
                const selected = p.projectId === project?.projectId && (!council || councilInProject);
                return (
                  <Pressable
                    key={p.projectId}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    accessibilityLabel={t("Use {name}", { name: p.projectDisplayName })}
                    onPress={() => onChoose(p.projectId, true)}
                    style={(st) => [{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 9,
                      paddingVertical: 7,
                      paddingHorizontal: 10,
                      borderRadius: R.control,
                      backgroundColor: selected ? alpha(c.accent, 0.14) : (st as Hover).hovered ? alpha(c.foreground, 0.05) : "transparent",
                      transform: [{ scale: (st as Hover).pressed ? 0.985 : 1 }],
                    } as ViewStyle, ease]}
                  >
                    <Icon name="Folder" size={13} color={selected ? c.accent : c.foregroundMuted} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: selected ? "600" : "500", fontFamily: SANS }}>
                        {p.projectDisplayName}
                      </Text>
                      <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, fontFamily: SANS }}>
                        {p.projectRootPath}
                      </Text>
                    </View>
                  </Pressable>
                );
              })
            )}
          </ScrollView>
        </View>
      </Fold>
    </>
  );
}
