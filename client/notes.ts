/**
 * Notes that travel with the next message. A surface that collects notes (the review in the
 * Overview panel, a plan step, a side-chat answer) hands them to the chat's composer as attachments:
 * Paseo draws each as a chip with a remove button, keeps it until you send, and gives the agent its
 * text along with your message. Nothing is sent by adding a note.
 *
 *   const notes = useNoteSink(agentId);
 *   if (notes.ready) notes.add([{ kind: "line", path, line, side, excerpt, note }]);
 *   else await send(reviewMessage(...));   // the chat's composer isn't available: send as one message
 */
import { useComposers } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { NOTES_SOURCE, freshNotes, type Note } from "../shared/notes";

export type { Note };

export function useNoteSink(agentId: string | null | undefined): { ready: boolean; add: (notes: readonly Note[]) => number } {
  const [composer] = useComposers({ agentId: agentId ?? "" });
  return useMemo(
    () => ({
      ready: !!composer,
      /** Adds the notes that aren't on the composer yet; returns how many were added. */
      add(notes) {
        if (!composer) return 0;
        const fresh = freshNotes(composer.attachments, notes);
        for (const item of fresh) composer.addAttachment({ sourceId: NOTES_SOURCE, item });
        return fresh.length;
      },
    }),
    [composer],
  );
}
