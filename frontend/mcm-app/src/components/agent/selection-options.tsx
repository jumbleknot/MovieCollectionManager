/**
 * SelectionOptions (013 US7) — client adapter for the `render_selection` tool.
 *
 * The unified search workflow (agents/movie-assistant/src/nodes/search.py) emits a generalized
 * `render_selection` AG-UI tool call carrying `options: [{ label, value, kind, group? }]` and,
 * since feature 112, an optional `groups: [{ key, title, hasMore }]` — movie/web result buttons,
 * collection-name buttons, and control buttons ("Search the web" / "Search my collections" /
 * "Exit search"). Tapping a button posts the option's canonical `value` through the SAME send path
 * as the dock input, which re-enters the pure-code search state machine — so no model decision
 * changes and the assistant text reply remains the fallback for clients that don't render the tool.
 *
 * 112 (contracts/render-selection-groups.md): one search covers every collection, so owned results
 * arrive grouped by collection. Each group gets a header with the collection name (and a "more than
 * shown" note when it has more matches), then its picks capped at 5 with its OWN "Show N more" —
 * per group, so a large first group never hides the other collections. Picks without a known group
 * render after the grouped section exactly as before.
 *
 * The "pickable" results (kind `movie` | `collection`) are capped at 5 with a "view more" overflow
 * (reuses the US4 disambiguation cap); the workflow `scope` | `control` buttons are always shown so
 * the user can never lose the way out (e.g. "Exit search") behind the overflow.
 *
 * Universal Generative UI: one React Native component, identical on web + Android.
 */
import React, { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, Text } from '@mcm/design-system';
import { useTheme } from '@tamagui/core';
import { useFrontendTool } from '@copilotkit/react-native';
import { z } from 'zod';

import { ToolCallPending } from '@/components/agent/tool-call-pending';

import { useAssistantRun } from '@/hooks/use-assistant';

/** AG-UI tool name — must match the search node's emitted tool call (generative_ui_tools.py). */
export const RENDER_SELECTION_TOOL = 'render_selection';

/** Max result buttons shown before the overflow control (≤5, mirrors US4). */
export const SELECTION_VISIBLE_LIMIT = 5;

export type SelectionKind = 'movie' | 'collection' | 'scope' | 'control';

export type SelectionOption = {
  label: string;
  value: string;
  kind: SelectionKind;
  /** 112: the `groups[].key` (collection id) an owned result belongs to. */
  group?: string;
};

/** 112: one collection's results — `key` is the collection id, `title` its name. */
export type SelectionGroup = {
  key: string;
  title: string;
  /** The collection has more matches than are listed. */
  hasMore: boolean;
};

export type SelectionOptionsProps = {
  options: SelectionOption[];
  groups?: SelectionGroup[];
};

/** Shown under a group header when that collection has more matches than are listed (FR-012). */
export const MORE_THAN_SHOWN_NOTE = 'More matches than shown — try a fuller title.';

/** Result picks are capped + overflowed; workflow controls (scope/control) are always shown. */
const isPickable = (o: SelectionOption) => o.kind === 'movie' || o.kind === 'collection';

export function SelectionOptions({ options, groups }: SelectionOptionsProps) {
  // Same resilient send path as the dock input (use-assistant.tsx) — posts the canonical value
  // and runs the agent, queueing the tap if the CopilotKit-RN agent registry is transiently
  // empty so the pick is never silently dropped (the agent-card-navigate / navigate-movie flake).
  const { run } = useAssistantRun();
  const theme = useTheme();
  // Expanded overflow per section: a group key, or '' for the ungrouped picks.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());

  const knownGroups = groups ?? [];
  const groupKeys = new Set(knownGroups.map((g) => g.key));
  const picks = options.filter(isPickable);
  const controls = options.filter((o) => !isPickable(o));
  const groupOf = (o: SelectionOption) =>
    o.group !== undefined && groupKeys.has(o.group) ? o.group : '';

  // Display order: each group's picks in `groups` order, then the ungrouped picks. `n` in the
  // pick testID runs across ALL picks in this order (hidden ones included), so a pick keeps its
  // testID whether or not an overflow above it is expanded.
  const sections = [
    ...knownGroups.map((g) => ({ key: g.key, group: g as SelectionGroup | null })),
    { key: '', group: null as SelectionGroup | null },
  ].map((section) => ({ ...section, picks: picks.filter((o) => groupOf(o) === section.key) }));

  const choose = useCallback(
    (o: SelectionOption) => {
      if (!o.value) return;
      run(o.value);
    },
    [run],
  );

  // All buttons share the SAME DS Button (outlined, full-width) — the previous bespoke styles
  // (esp. the dashed low-contrast scope/control variant) were hard to see; one button style now.
  const renderButton = (o: SelectionOption, i: number, kind: string, groupTitle?: string) => (
    <Button
      key={`${kind}-${o.value || 'opt'}-${i}`}
      testID={`selection-option-${kind}-${i}`}
      variant="outlined"
      label={o.label}
      onPress={() => choose(o)}
      accessibilityLabel={groupTitle ? `Choose ${o.label} in ${groupTitle}` : `Choose ${o.label}`}
      justifyContent="flex-start"
      multiline
    />
  );

  let pickIndex = 0;
  return (
    <View testID="selection-options" style={styles.container}>
      {sections.map((section, sectionIndex) => {
        const first = pickIndex;
        pickIndex += section.picks.length;
        if (section.picks.length === 0) return null;
        const open = expanded.has(section.key);
        const shown = open ? section.picks : section.picks.slice(0, SELECTION_VISIBLE_LIMIT);
        const hidden = section.picks.length - SELECTION_VISIBLE_LIMIT;
        const moreTestID = section.group ? `selection-more-${sectionIndex}` : 'selection-more';
        return (
          <View key={section.key || 'ungrouped'} style={styles.section}>
            {section.group ? (
              <View testID={`selection-group-${sectionIndex}`} accessibilityRole="header">
                <Text
                  fontFamily="heading"
                  fontSize={14}
                  fontWeight="600"
                  color={theme.onSurface?.val}
                >
                  {section.group.title}
                </Text>
                {section.group.hasMore ? (
                  <Text fontFamily="body" fontSize={12} color={theme.onSurfaceVariant?.val}>
                    {MORE_THAN_SHOWN_NOTE}
                  </Text>
                ) : null}
              </View>
            ) : null}
            {shown.map((o, i) => renderButton(o, first + i, 'pick', section.group?.title))}
            {!open && hidden > 0 ? (
              <Button
                testID={moreTestID}
                variant="text"
                label={`Show ${hidden} more…`}
                onPress={() => setExpanded((prev) => new Set(prev).add(section.key))}
                accessibilityLabel={
                  section.group
                    ? `Show ${hidden} more matches in ${section.group.title}`
                    : `Show ${hidden} more matches`
                }
                justifyContent="flex-start"
              />
            ) : null}
          </View>
        );
      })}
      {controls.map((o, i) => renderButton(o, i, 'control'))}
    </View>
  );
}

/** Zod schema for the `render_selection` tool args (mirrors generative_ui_tools output). */
export const renderSelectionParameters = z.object({
  options: z.array(
    z.object({
      label: z.string(),
      value: z.string(),
      kind: z.enum(['movie', 'collection', 'scope', 'control']),
      group: z.string().optional(),
    }),
  ),
  groups: z
    .array(z.object({ key: z.string(), title: z.string(), hasMore: z.boolean() }))
    .optional(),
});

/**
 * Registers the `render_selection` generative-UI tool with CopilotKit so the dock renders the
 * search workflow's selectable buttons inline. Mount once inside the dock (alongside the other
 * render tools).
 */
export function useRenderSelectionTool(): void {
  useFrontendTool<SelectionOptionsProps>({
    name: RENDER_SELECTION_TOOL,
    description:
      'Display selectable buttons for the movie-search workflow — results grouped by collection, collections, or controls. Tapping one advances the search.',
    parameters: renderSelectionParameters,
    // 066/#265: 1.70 streams arguments, so `args` may be missing required fields. Gate on the
    // SAME schema the model is given — never on `status`, which is pinned at `inProgress` here.
    render: ({ args }) => {
      const parsed = renderSelectionParameters.safeParse(args);
      return parsed.success ? (
        <SelectionOptions {...parsed.data} />
      ) : (
        <ToolCallPending label="Preparing the options…" />
      );
    },
  });
}

const styles = StyleSheet.create({
  container: { gap: 6, paddingVertical: 4 },
  section: { gap: 6 },
});
