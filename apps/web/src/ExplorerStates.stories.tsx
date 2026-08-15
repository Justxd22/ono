import type { Meta, StoryObj } from '@storybook/react-vite';
import { Panel, StatusDot } from '@ono/ui';

type ExplorerState = 'scanning' | 'verified-empty' | 'frozen' | 'reorganized';

function ExplorerStateStory({ state }: { state: ExplorerState }) {
  const warning =
    state === 'frozen'
      ? [
          'VERIFICATION FROZEN.',
          'Source quorum is unavailable. Showing the last verified snapshot.',
        ]
      : state === 'reorganized'
        ? [
            'CHAIN REORGANIZATION OBSERVED.',
            'Orphaned observations were removed and the board was recomputed.',
          ]
        : undefined;
  return (
    <div className="app-shell" data-scanner-status={state === 'scanning' ? 'loading' : 'ready'}>
      <div className="observatory-backdrop" aria-hidden="true">
        <div className="bg-gradient-orbs" />
        <div className="bg-pulse-wipe" />
        <div className="bg-grid-matrix" />
      </div>
      <main>
        <section className="hero">
          <div className="hero-content">
            <h1>
              The burn is
              <br />
              <span>the signal.</span>
            </h1>
            <p className="lede">
              Independently verify onion advertisements burned into Bitcoin blocks.
            </p>
            {warning && (
              <div className="warning">
                <strong>{warning[0]}</strong> {warning[1]}
              </div>
            )}
          </div>
          <aside className="hero-telemetry-visual" aria-hidden="true">
            <div className="hero-onion-emblem">
              <img
                className="hero-onion-img"
                src="/brand/ono-mark-512.png"
                alt="ONO Onion Emblem"
                width={220}
                height={220}
              />
            </div>
          </aside>
        </section>
        <Panel className="scan-rail">
          <div>
            <span className="label">CURRENT EPOCH</span>
            <strong>#900,144</strong>
          </div>
          <div className="scan-track">
            <i />
            <span>
              {state === 'scanning' ? 'FETCHING SLOT BLOCKS' : '2 / 2 SLOT BLOCKS VERIFIED'}
            </span>
          </div>
          <div>
            <span className="label">CHAIN TIP</span>
            <strong>#900,150</strong>
          </div>
          <div>
            <span className="label">STATE</span>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <StatusDot
                state={
                  state === 'frozen' ? 'warning' : state === 'scanning' ? 'scanning' : 'verified'
                }
              />
              <strong>{state.toUpperCase()}</strong>
            </div>
          </div>
        </Panel>
        <Panel className="table-panel">
          <div className="table-head">
            <span>Rank / Service</span>
            <span>Burn</span>
            <span>Evidence</span>
          </div>
          <div className="board-state">
            {state === 'scanning' ? (
              <>
                <span className="pulse" /> Verifying blocks locally…
              </>
            ) : (
              'No valid ONO records were found in the current daily slots.'
            )}
          </div>
        </Panel>
      </main>
    </div>
  );
}

const meta = {
  title: 'Explorer/Verification states',
  component: ExplorerStateStory,
  args: { state: 'scanning' },
  argTypes: {
    state: { control: 'select', options: ['scanning', 'verified-empty', 'frozen', 'reorganized'] },
  },
} satisfies Meta<typeof ExplorerStateStory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Scanning: Story = {};
export const VerifiedEmpty: Story = { args: { state: 'verified-empty' } };
export const FrozenSnapshot: Story = { args: { state: 'frozen' } };
export const ChainReorganized: Story = { args: { state: 'reorganized' } };
export const RightToLeft: Story = { args: { state: 'frozen' }, globals: { locale: 'ar' } };
