import { Component, ReactNode } from 'react';

interface Props {
  /** A new value starts the card over: its checks were read or worked out again. */
  resetKey: unknown;
  /** Told once when what it holds could not be drawn, so the page holds Sign. */
  onBroken: () => void;
  children: ReactNode;
}

interface State {
  broken: boolean;
  key: unknown;
}

/**
 * Around what a card shows under its sentence. Whatever throws while it is
 * drawn is said in red on that card, and the page holds its Sign and Carry it
 * out; every other card stays, and Discard stays on this one. The app had no
 * boundary at all: one hand-built proposal with a date past any calendar
 * blanked the whole page of its safe for every visitor, Discard included
 * (VEST-01, audit of 8 Dec 2026).
 */
export class CardBoundary extends Component<Props, State> {
  state: State = { broken: false, key: this.props.resetKey };

  static getDerivedStateFromProps(props: Props, state: State) {
    return props.resetKey === state.key
      ? null
      : { broken: false, key: props.resetKey };
  }

  static getDerivedStateFromError() {
    return { broken: true };
  }

  componentDidCatch() {
    this.props.onBroken();
  }

  render() {
    return this.state.broken ? (
      <p className='mt-2 text-xs text-[#F87171]'>
        The checks of this action could not be shown: it holds something mvxsafe
        cannot draw. Do not sign it or carry it out; check it in the explorer
        with every board member. Discard stays, once it carries no signature.
      </p>
    ) : (
      this.props.children
    );
  }
}
