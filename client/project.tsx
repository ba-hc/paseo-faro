/**
 * Add project: one box takes a folder on the host, a git URL or `owner/repo`, or a name. A clone runs
 * as a job on the daemon and shows git's own progress; once it lands, New thread opens on it.
 */
import { usePaseo, useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { projectAdd, projectJob, projectRepos, sourceKind } from "../shared/project-contracts";
import { openScreen } from "./data";
import { t } from "./i18n";
import { Btn, FONT, Ico, RADIUS, Row, T, type C } from "./kit";

type Repo = { name: string; description: string | null; private: boolean };

export function ProjectScreen({ theme, params }: PluginScreenProps) {
  const c = theme.colors;
  const paseo = usePaseo();
  const toast = useToast();
  const add = useRpc(projectAdd);
  const job = useRpc(projectJob);
  const listRepos = useRpc(projectRepos);
  const [source, setSource] = useState(params.source ?? "");
  const [busy, setBusy] = useState<null | "open" | "clone" | "create">(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [repos, setRepos] = useState<Repo[]>([]);
  const inputRef = useRef<{ focus(): void } | null>(null);

  useEffect(() => {
    const id = setTimeout(() => inputRef.current?.focus(), 0);
    listRepos({})
      .then((r) => setRepos(r.repos))
      .catch(() => undefined);
    return () => clearTimeout(id);
  }, [params.n]);

  const kind = sourceKind(source);
  const action = kind === "path" ? "open" : kind === "git" ? "clone" : "create";
  const label = action === "open" ? t("Open") : action === "clone" ? t("Clone") : t("Create");

  async function finish(path: string, note: string) {
    const ws = await paseo.workspaces.open(path);
    toast.show(note);
    setSource("");
    openScreen("new", ws.projectId ? { project: ws.projectId } : {});
  }

  async function go(input = source, create = false) {
    const value = input.trim();
    if (!value || busy) return;
    const act = create ? "create" : sourceKind(value) === "path" ? "open" : sourceKind(value) === "git" ? "clone" : "create";
    setBusy(act);
    setError(null);
    setProgress(null);
    try {
      const out = await add({ source: value, create });
      if (out.kind === "cloning" && out.jobId) {
        // git's own progress, a line a second, until the clone is done.
        for (;;) {
          await new Promise((r) => setTimeout(r, 800));
          const state = await job({ jobId: out.jobId });
          setProgress(state.progress);
          if (state.state === "done") break;
          if (state.state === "failed") throw new Error(state.error ?? "git clone failed");
        }
        await finish(out.path, t("Cloned into {path}", { path: out.path }));
      } else {
        await finish(out.path, out.kind === "created" ? t("Created {path}", { path: out.path }) : t("Opened {path}", { path: out.path }));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      setProgress(null);
    }
  }

  const busyLabel = busy === "open" ? t("Opening…") : busy === "clone" ? t("Cloning…") : busy === "create" ? t("Creating…") : null;
  const filter = source.trim().toLowerCase();
  const shownRepos = repos.filter((r) => !filter || kind !== "name" || r.name.toLowerCase().includes(filter)).slice(0, 12);

  return (
    <ScrollView style={{ flex: 1, backgroundColor: c.surface0 }} contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled">
      <View style={{ width: "100%", maxWidth: 640, alignSelf: "center", paddingHorizontal: 20, paddingTop: "14%" as never, paddingBottom: 40, gap: 12 }}>
        <T c={c} size="title" weight="600">
          {t("Add project")}
        </T>
        <T c={c} muted>
          {t("Open a folder on this host, clone a repository, or start an empty project.")}
        </T>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderColor: c.border, borderRadius: RADIUS + 4, backgroundColor: c.surface1, paddingLeft: 12, paddingRight: 6, height: 44 }}>
          <Ico name={action === "open" ? "Folder" : action === "clone" ? "GitBranch" : "FolderPlus"} color={c.foregroundMuted} />
          <TextInput
            ref={inputRef as never}
            value={source}
            onChangeText={(v) => (setSource(v), setError(null))}
            onSubmitEditing={() => void go()}
            placeholder={t("Folder, git URL or owner/repo")}
            placeholderTextColor={c.foregroundMuted}
            autoCapitalize="none"
            autoCorrect={false}
            style={{ flex: 1, color: c.foreground, fontSize: FONT.base + 1, outlineStyle: "none", height: 40 } as never}
          />
          <Btn c={c} kind="primary" label={busyLabel ?? label} disabled={!source.trim() || !!busy} onPress={() => void go()} />
        </View>
        {progress ? (
          <T c={c} size="small" muted style={{ fontFamily: "monospace" }} lines={1}>
            {progress}
          </T>
        ) : null}
        {error ? (
          <T c={c} size="small" color={c.statusDanger} selectable>
            {error}
          </T>
        ) : null}
        {kind === "name" && source.trim() ? (
          <T c={c} size="small" muted>
            {`${t("New empty project")}: ${source.trim()}`}
          </T>
        ) : null}

        {shownRepos.length ? (
          <View style={{ marginTop: 12 }}>
            <T c={c} size="tiny" weight="600" muted style={{ textTransform: "uppercase", letterSpacing: 0.6, paddingHorizontal: 8, marginBottom: 4 }}>
              {t("Recent repositories")}
            </T>
            {shownRepos.map((r) => (
              <RepoRow key={r.name} c={c} repo={r} disabled={!!busy} onClone={() => void go(r.name)} />
            ))}
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}

function RepoRow({ c, repo, onClone, disabled }: { c: C; repo: Repo; onClone: () => void; disabled: boolean }) {
  return (
    <Row c={c} onPress={disabled ? undefined : onClone} style={{ minHeight: 38 }}>
      <Ico name={repo.private ? "Lock" : "BookMarked"} size={13} color={c.foregroundMuted} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <T c={c} lines={1} weight="500">
          {repo.name}
        </T>
        {repo.description ? (
          <T c={c} size="small" muted lines={1}>
            {repo.description}
          </T>
        ) : null}
      </View>
      <T c={c} size="small" muted>
        {t("Clone")}
      </T>
    </Row>
  );
}
