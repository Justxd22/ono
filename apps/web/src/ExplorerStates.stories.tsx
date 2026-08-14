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
    <main>
      <section className="hero">
        <p className="eyebrow">
          <span className="pulse" /> BITCOIN-BACKED ADVERTISING OBSERVATORY
        </p>
        <h1>
          The burn is
          <br />
          <span>the signal.</span>
        </h1>
        {warning && (
          <div className="warning">
            <strong>{warning[0]}</strong> {warning[1]}
          </div>
        )}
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
          <strong>#900,151</strong>
        </div>
        <div>
          <span className="label">STATUS</span>
          <strong>
            <StatusDot
              state={
                state === 'frozen' ? 'warning' : state === 'scanning' ? 'scanning' : 'verified'
              }
            />{' '}
            {state.toUpperCase()}
          </strong>
        </div>
      </Panel>
      <section className="board-heading">
        <div>
          <p className="eyebrow">LIVE BOARD / DAILY</p>
          <h2>Observed burns</h2>
        </div>
      </section>
      <Panel className="table-panel">
        <div className="table-head">
          <span>RANK / SERVICE</span>
          <span>BURN</span>
          <span>EVIDENCE</span>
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
