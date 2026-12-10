/**
 * SelectionOptions unit tests (013 US7 / T064).
 *
 * The search node emits a `render_selection` tool call carrying `{ label, value, kind }` options.
 * This component renders result picks (kind movie/collection) capped at 5 + overflow, and always
 * shows workflow controls (scope/control). A tap posts the option `value` through the same send
 * path as the dock input. Only the CopilotKit agent source is mocked.
 */
import React from 'react';
import { fireEvent, render } from '@/test-support/render';
import * as copilot from '@copilotkit/react-native';

import { SelectionOptions, renderSelectionParameters } from '@/components/agent/selection-options';

jest.mock('@copilotkit/react-native', () => ({
  useAgent: jest.fn(),
  useCopilotKit: jest.fn(),
  useFrontendTool: jest.fn(),
}));

const mockedUseAgent = copilot.useAgent as unknown as jest.Mock;
const mockedUseCopilotKit = copilot.useCopilotKit as unknown as jest.Mock;

const addMessage = jest.fn();
const runAgent = jest.fn();
const getAgent = jest.fn();

beforeEach(() => {
  addMessage.mockClear();
  runAgent.mockClear();
  getAgent.mockReset();
  mockedUseAgent.mockReturnValue({ agent: { isRunning: false, addMessage }, isReady: true });
  mockedUseCopilotKit.mockReturnValue({ copilotkit: { runAgent, getAgent } });
});

describe('SelectionOptions', () => {
  it('renders result + control buttons and posts the canonical value on tap (US7-AC2)', async () => {
    const options = [
      { label: 'Avatar (2009)', value: 'Avatar (2009)', kind: 'movie' as const },
      {
        label: 'Avatar: The Way of Water (2022)',
        value: 'Avatar: The Way of Water (2022)',
        kind: 'movie' as const,
      },
      { label: 'Exit search', value: 'exit search', kind: 'control' as const },
    ];
    const { getByTestId } = await render(<SelectionOptions options={options} />);
    await fireEvent.press(getByTestId('selection-option-pick-1'));
    expect(addMessage).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'user', content: 'Avatar: The Way of Water (2022)' }),
    );
    expect(runAgent).toHaveBeenCalled();
  });

  it('always shows control buttons even when results overflow (US7-AC6)', async () => {
    const picks = Array.from({ length: 7 }, (_, i) => ({
      label: `M${i} (200${i})`,
      value: `M${i} (200${i})`,
      kind: 'movie' as const,
    }));
    const controls = [
      { label: 'Search the web', value: 'search the web', kind: 'control' as const },
      { label: 'Exit search', value: 'exit search', kind: 'control' as const },
    ];
    const { getByTestId, queryByTestId } = await render(
      <SelectionOptions options={[...picks, ...controls]} />,
    );
    expect(getByTestId('selection-option-pick-4')).toBeTruthy(); // 5th result shown
    expect(queryByTestId('selection-option-pick-5')).toBeNull(); // 6th hidden until expanded
    expect(getByTestId('selection-more')).toBeTruthy();
    // controls are NOT behind the overflow — both always rendered
    expect(getByTestId('selection-option-control-0')).toBeTruthy();
    expect(getByTestId('selection-option-control-1')).toBeTruthy();

    await fireEvent.press(getByTestId('selection-more'));
    expect(getByTestId('selection-option-pick-6')).toBeTruthy(); // beyond-first-5 reachable
  });

  it('falls back to the live registry agent when the hook agent is transiently null (resilient pick-tap)', async () => {
    // The CopilotKit-RN registry can lag a render: useAgent() returns null while the
    // core registry already has the agent. The pick-tap must resolve from the registry
    // (copilotkit.getAgent) rather than no-op.
    const liveAgent = { isRunning: false, addMessage };
    mockedUseAgent.mockReturnValue({ agent: null });
    getAgent.mockReturnValue(liveAgent);
    const options = [{ label: 'Avatar (2009)', value: 'Avatar (2009)', kind: 'movie' as const }];
    const { getByTestId } = await render(<SelectionOptions options={options} />);
    await fireEvent.press(getByTestId('selection-option-pick-0'));
    expect(addMessage).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'user', content: 'Avatar (2009)' }),
    );
    expect(runAgent).toHaveBeenCalledWith(expect.objectContaining({ agent: liveAgent }));
  });

  it('queues the pick and flushes it when the agent appears (transient empty registry)', async () => {
    // Both the hook agent AND the registry are momentarily empty at tap time. The pick
    // must NOT be dropped — it is queued and fired once the agent registers.
    mockedUseAgent.mockReturnValue({ agent: null });
    getAgent.mockReturnValue(undefined);
    const options = [{ label: 'Avatar (2009)', value: 'Avatar (2009)', kind: 'movie' as const }];
    const { getByTestId, rerender } = await render(<SelectionOptions options={options} />);
    await fireEvent.press(getByTestId('selection-option-pick-0'));
    expect(runAgent).not.toHaveBeenCalled(); // dropped today; must be queued

    // Agent registers on a later render — the queued pick flushes.
    const lateAgent = { isRunning: false, addMessage };
    mockedUseAgent.mockReturnValue({ agent: lateAgent, isReady: true });
    await rerender(<SelectionOptions options={options} />);
    expect(addMessage).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'user', content: 'Avatar (2009)' }),
    );
    expect(runAgent).toHaveBeenCalledWith(expect.objectContaining({ agent: lateAgent }));
  });

  it('posts a scope choice on tap (US7-AC4)', async () => {
    const options = [
      { label: 'Search a collection', value: 'search a collection', kind: 'scope' as const },
      { label: 'Search the web', value: 'search the web', kind: 'scope' as const },
    ];
    const { getByTestId } = await render(<SelectionOptions options={options} />);
    await fireEvent.press(getByTestId('selection-option-control-1'));
    expect(addMessage).toHaveBeenCalledWith(expect.objectContaining({ content: 'search the web' }));
  });
});

/**
 * 112 US1 (T012) — results grouped by collection.
 *
 * contracts/render-selection-groups.md "Rendering rules": a header per group (`selection-group-<i>`)
 * showing the collection name; a "More matches than shown" note when `hasMore`; at most 5 picks per
 * group with a per-group `selection-more-<i>`; pick testIDs `selection-option-pick-<n>` with `n`
 * running across all picks in display order; a grouped pick's accessibility label names its
 * collection. Ungrouped payloads render exactly as before (the tests above are unchanged).
 */
describe('SelectionOptions — collection groups (112)', () => {
  const groups = [
    { key: 'c-sci', title: 'Sci-Fi', hasMore: false },
    { key: 'c-fav', title: 'Favorites', hasMore: true },
  ];
  const pick = (label: string, group: string) => ({
    label,
    value: `${label} in ${group}`,
    kind: 'movie' as const,
    group,
  });
  const controls = [
    { label: 'Search the web', value: 'search the web', kind: 'control' as const },
    { label: 'Exit search', value: 'exit search', kind: 'control' as const },
  ];

  it('renders a header per group, in order, showing the collection name', async () => {
    const options = [pick('Dune (2021)', 'c-sci'), pick('Dune (2021)', 'c-fav'), ...controls];
    const { getByTestId } = await render(<SelectionOptions options={options} groups={groups} />);
    expect(getByTestId('selection-group-0')).toHaveTextContent(/Sci-Fi/);
    expect(getByTestId('selection-group-1')).toHaveTextContent(/Favorites/);
  });

  it('shows the "more matches than shown" note only on a hasMore group', async () => {
    const options = [pick('Dune (2021)', 'c-sci'), pick('Dune (2021)', 'c-fav')];
    const { getByTestId } = await render(<SelectionOptions options={options} groups={groups} />);
    expect(getByTestId('selection-group-1')).toHaveTextContent(/More matches than shown/);
    expect(getByTestId('selection-group-0')).not.toHaveTextContent(/More matches than shown/);
  });

  it('caps each group at 5 with its own overflow, and numbers picks across groups', async () => {
    const sci = Array.from({ length: 7 }, (_, i) => pick(`S${i} (200${i})`, 'c-sci'));
    const fav = [pick('F0 (2010)', 'c-fav'), pick('F1 (2011)', 'c-fav')];
    const { getByTestId, queryByTestId } = await render(
      <SelectionOptions options={[...sci, ...fav, ...controls]} groups={groups} />,
    );
    // group 0: picks 0-4 visible, 5-6 behind selection-more-0
    expect(getByTestId('selection-option-pick-4')).toHaveTextContent('S4 (2004)');
    expect(queryByTestId('selection-option-pick-5')).toBeNull();
    expect(getByTestId('selection-more-0')).toBeTruthy();
    // group 1 is NOT hidden behind group 0's overflow; its numbering continues across groups
    expect(getByTestId('selection-option-pick-7')).toHaveTextContent('F0 (2010)');
    expect(getByTestId('selection-option-pick-8')).toHaveTextContent('F1 (2011)');
    expect(queryByTestId('selection-more-1')).toBeNull();
    // controls stay visible
    expect(getByTestId('selection-option-control-1')).toBeTruthy();

    await fireEvent.press(getByTestId('selection-more-0'));
    expect(getByTestId('selection-option-pick-6')).toHaveTextContent('S6 (2006)');
  });

  it('labels a grouped pick with its collection for screen readers, and posts its value', async () => {
    const options = [pick('Dune (2021)', 'c-sci'), pick('Dune (2021)', 'c-fav')];
    const { getByTestId } = await render(<SelectionOptions options={options} groups={groups} />);
    expect(getByTestId('selection-option-pick-1').props.accessibilityLabel).toBe(
      'Choose Dune (2021) in Favorites',
    );
    await fireEvent.press(getByTestId('selection-option-pick-1'));
    expect(addMessage).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'user', content: 'Dune (2021) in c-fav' }),
    );
  });

  it('renders picks with an unknown group after the grouped section, ungrouped', async () => {
    const options = [pick('Dune (2021)', 'c-sci'), pick('Lost (2000)', 'c-gone')];
    const { getByTestId, queryByTestId } = await render(
      <SelectionOptions options={options} groups={[groups[0]]} />,
    );
    expect(getByTestId('selection-group-0')).toHaveTextContent(/Sci-Fi/);
    expect(queryByTestId('selection-group-1')).toBeNull();
    expect(getByTestId('selection-option-pick-1').props.accessibilityLabel).toBe(
      'Choose Lost (2000)',
    );
  });

  it('accepts payloads with and without group/groups in the tool schema', () => {
    expect(
      renderSelectionParameters.safeParse({
        options: [{ label: 'A', value: 'A', kind: 'movie' }],
      }).success,
    ).toBe(true);
    expect(
      renderSelectionParameters.safeParse({
        options: [{ label: 'A', value: 'A in X', kind: 'movie', group: 'c1' }],
        groups: [{ key: 'c1', title: 'X', hasMore: false }],
      }).success,
    ).toBe(true);
  });
});
