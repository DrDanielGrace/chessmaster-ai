// Built-in instructional games for 1-click review — every entry is a real,
// completed, public-domain game line that must parse under chess.js.

export interface SampleGame {
  id: string;
  title: string;
  note: string;
  pgn: string;
}

export const SAMPLE_GAMES: SampleGame[] = [
  {
    id: 'opera',
    title: 'Opera Game',
    note: 'Morphy 1858 — rapid development and a mating attack.',
    pgn: `[White "Paul Morphy"]
[Black "Duke Karl / Count Isouard"]
[Result "1-0"]
[Event "Opera Game, Paris"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6
7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7
12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8
17. Rd8# 1-0`
  },
  {
    id: 'blunder-study',
    title: 'Blunder Study',
    note: 'The Legal Trap — greedy 5...Nd4? loses to a mating net.',
    pgn: `[White "Study White"]
[Black "Study Black"]
[Result "1-0"]
[Event "Tactical Blunder Study"]

1. e4 e5 2. Nf3 d6 3. Bc4 Bg4 4. Nc3 Nc6 5. O-O Nd4 6. Nxe5 Bxd1
7. Bxf7+ Ke7 8. Nd5# 1-0`
  },
  {
    id: 'endgame',
    title: 'Endgame',
    note: 'Back-rank conversion — Black\'s only interposition still loses.',
    pgn: `[White "Study White"]
[Black "Study Black"]
[Result "1-0"]
[Event "Endgame Conversion Study"]
[SetUp "1"]
[FEN "7k/8/6K1/8/8/8/8/1Rr5 w - - 0 1"]

1. Rb8+ Rc8 2. Rxc8# 1-0`
  }
];
