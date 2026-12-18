// VAULTBREAKER — entry program (Node 22, standard library only).
// The playable game is the static site in game/ (open game/index.html in a
// desktop browser; it runs offline with no network requests). This program
// hands the entry in: it copies game/ and screenshots/ beside itself into
// the output directory and writes dossier.json there with the vendored
// make.fun library, which is the summary the judge reads.
//
// Before handing in, it also runs a deterministic headless simulation of
// the game's core rules (follow-suit trick-taking, rotating trump, chip
// pot, streak bonus, first to crack 3 of 5 locks) with a fixed seed, and
// refuses to write a dossier if a simulated match cannot reach a win or
// a loss. That keeps a broken rules change from shipping silently.
//
// Local check:  mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts

import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError, type DossierCaps } from './vendor/makefun-game.ts';

/* ------------------------------------------------------------------ */
/* Deterministic rules simulation (mirrors game/index.html)           */
/* ------------------------------------------------------------------ */

interface Card { suit: number; rank: number } // suit 0..3, rank 0..12 (2..A)

function makeRng(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => { s = (s * 48271) % 2147483647; return s / 2147483647; };
}

function shuffledDeck(rnd: () => number): Card[] {
  const deck: Card[] = [];
  for (let suit = 0; suit < 4; suit++)
    for (let rank = 0; rank < 13; rank++) deck.push({ suit, rank });
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  return deck;
}

function beats(a: Card, b: Card, trump: number): boolean {
  if (a.suit === b.suit) return a.rank > b.rank;
  return a.suit === trump;
}

/** Greedy legal play: cheapest winning card if following, else dump low. */
function choose(hand: Card[], led: Card | null, trump: number): Card {
  const byRank = [...hand].sort((x, y) => x.rank - y.rank);
  if (!led) {
    const strong = hand.filter(c => c.rank >= 10 && c.suit !== trump);
    if (strong.length) return strong.sort((x, y) => y.rank - x.rank)[0]!;
    return byRank.find(c => c.suit !== trump) ?? byRank[0]!;
  }
  const follow = hand.filter(c => c.suit === led.suit);
  if (follow.length) {
    const winners = follow.filter(c => c.rank > led.rank).sort((x, y) => x.rank - y.rank);
    return winners[0] ?? follow.sort((x, y) => x.rank - y.rank)[0]!;
  }
  const trumps = hand.filter(c => c.suit === trump).sort((x, y) => x.rank - y.rank);
  if (trumps.length && led.rank >= 8) return trumps[0]!;
  return byRank.find(c => c.suit !== trump) ?? byRank[0]!;
}

interface MatchResult { won: boolean; locksYou: number; locksVex: number; chipsYou: number; chipsVex: number; tricks: number }

function simulateMatch(seed: number): MatchResult {
  const rnd = makeRng(seed);
  let chipsYou = 1000, chipsVex = 1000, locksYou = 0, locksVex = 0, tricks = 0;
  for (let round = 1; round <= 5; round++) {
    const trump = (round - 1) % 4;
    const deck = shuffledDeck(rnd);
    const myHand = deck.slice(0, 5), vexHand = deck.slice(5, 10);
    let myTricks = 0, vexTricks = 0, streak = 0;
    let leader: 'you' | 'vex' = round % 2 === 1 ? 'you' : 'vex';
    for (let trick = 0; trick < 5; trick++) {
      const stake = Math.min(25 * round, chipsYou, chipsVex);
      chipsYou -= stake; chipsVex -= stake;
      const pot = stake * 2;
      let myCard: Card, vexCard: Card;
      if (leader === 'you') {
        myCard = choose(myHand, null, trump);
        myHand.splice(myHand.indexOf(myCard), 1);
        vexCard = choose(vexHand, myCard, trump);
        vexHand.splice(vexHand.indexOf(vexCard), 1);
      } else {
        vexCard = choose(vexHand, null, trump);
        vexHand.splice(vexHand.indexOf(vexCard), 1);
        myCard = choose(myHand, vexCard, trump);
        myHand.splice(myHand.indexOf(myCard), 1);
      }
      tricks++;
      const youWin = leader === 'you' ? !beats(vexCard, myCard, trump) : beats(myCard, vexCard, trump);
      if (youWin) {
        myTricks++; streak++;
        let bonus = 0;
        if (streak >= 2) { bonus = Math.min(25 * streak, chipsVex); chipsVex -= bonus; }
        chipsYou += pot + bonus;
        leader = 'you';
      } else {
        vexTricks++; streak = 0;
        chipsVex += pot;
        leader = 'vex';
      }
      if (chipsYou <= 0 || chipsVex <= 0) break;
      if (myTricks === 3 || vexTricks === 3) break;
    }
    if (myTricks > vexTricks) { locksYou++; chipsYou += 150; }
    else { locksVex++; chipsVex += 150; }
    if (locksYou >= 3 || locksVex >= 3 || chipsYou <= 0 || chipsVex <= 0) break;
  }
  const won = locksYou >= 3 || chipsVex <= 0;
  return { won, locksYou, locksVex, chipsYou, chipsVex, tricks };
}

function selfCheck(): void {
  let wins = 0, losses = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const r = simulateMatch(seed * 7919);
    if (r.locksYou + r.locksVex > 5) throw new Error(`simulation seed ${seed}: too many locks`);
    if (r.chipsYou < 0 || r.chipsVex < 0) throw new Error(`simulation seed ${seed}: negative chips`);
    if (r.won) wins++; else losses++;
  }
  if (wins === 0 || losses === 0)
    throw new Error(`simulation is one-sided (wins=${wins} losses=${losses}); the game must be winnable and losable`);
  console.log(`VAULTBREAKER rules check: 400 seeded matches, ${wins} wins / ${losses} losses — winnable and losable.`);
}

/* ------------------------------------------------------------------ */
/* Hand the entry in                                                   */
/* ------------------------------------------------------------------ */

selfCheck();

const here = fileURLToPath(new URL('.', import.meta.url));
const out = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(out, { recursive: true });
cpSync(join(here, 'game'), join(out, 'game'), { recursive: true });
mkdirSync(join(out, 'screenshots'), { recursive: true });
if (existsSync(join(here, 'screenshots')))
  cpSync(join(here, 'screenshots'), join(out, 'screenshots'), { recursive: true });

// Caps the scorer applies: at most 4 screenshots of 256 KiB each, a bounded
// game/ tree, and a text budget for the dossier outline.
const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};
try {
  writeFileSync(join(out, 'dossier.json'), buildDossier(out, caps));
  console.log('VAULTBREAKER dossier written to', join(out, 'dossier.json'));
} catch (err) {
  if (err instanceof DossierError) {
    console.error('main.ts: no dossier.json written:', err.message);
    process.exitCode = 1;
  } else {
    throw err;
  }
}
