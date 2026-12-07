import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  ArrowLeft, BookOpen, Bot, ChevronRight, CircleHelp, Copy, Globe2, KeyRound, Moon, Pencil,
  Settings, Shield, Sparkles, Smartphone, SlidersHorizontal, Sun, Trophy,
  Users, UserRound, CircleUserRound, Volume2, VolumeX, X, Zap, Image as ImageIcon,
} from 'lucide-react';
import { db } from '@/lib/firebase';
import { ref, set, get, update, onValue, off, onDisconnect, remove, runTransaction } from 'firebase/database';
import {
  colors, colorOrder, slotColor, initialPawns, getLegalPawns,
  movePawn, hasWon, getNextTurn, getProgress, chooseComputerMove, nextPlayerId,
  trackCoords, homeStretchCoords, safeCellIndices, getTrackStartColor,
  type Color, type Pawns, type GamePhase, type GameMode, type RoomState, type RoomPlayer,
} from '@/lib/ludo';
import { DiceDots } from '@/components/DiceDots';

type Mode = 'home' | 'game';
type Modal = 'settings' | 'friends' | 'computer' | 'pass' | 'online' | null;
type MatrixState = 'full' | 'minimized';
type Theme = 'light' | 'dark';

// Unique per browser tab / device — never shared across devices
function getMyPlayerId(): string {
  try {
    const existing = sessionStorage.getItem('ludo_my_player_id');
    if (existing) return existing;
    const id = `p_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
    sessionStorage.setItem('ludo_my_player_id', id);
    return id;
  } catch {
    return `p_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
  }
}

// Active colors = the colors of players actually in the room, in join order
function activeColorsFromRoom(data: RoomState): Color[] {
  const order: string[] = data.turnOrder ?? [];
  const active = order
    .map((id) => data.players?.[id]?.color)
    .filter((c): c is Color => !!c);
  return active.length >= 2 ? active : active.concat(colorOrder.filter((c) => !active.includes(c))).slice(0, 2);
}

// Auto gender-based avatar; variant 1/2 give alternate presets of the same gender
const genderAvatar = (gender: string, variant = 0): string => {
  const female = gender === 'Female';
  const bg = female ? ['#ef3340', '#d81b60', '#e91e63'][variant % 3] : ['#2760d8', '#1e56b0', '#3a7ae0'][variant % 3];
  const hair = female
    ? `<circle cx='50' cy='30' r='21' fill='#6b3a1f'/><circle cx='31' cy='42' r='8' fill='#6b3a1f'/><circle cx='69' cy='42' r='8' fill='#6b3a1f'/>`
    : `<path d='M31 38 Q50 18 69 38 L69 32 Q50 14 31 32 Z' fill='#3a2a18'/>`;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><circle cx='50' cy='50' r='50' fill='${bg}'/>${hair}<circle cx='50' cy='46' r='17' fill='#ffe0c2'/><circle cx='44' cy='44' r='2' fill='#333'/><circle cx='56' cy='44' r='2' fill='#333'/><path d='M44 53 Q50 58 56 53' stroke='#333' stroke-width='2' fill='none' stroke-linecap='round'/><path d='M24 96 Q50 68 76 96' fill='#ffffff' opacity='.9'/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
};

// Compress a picked image into a compact Data URL via canvas (max 150x150, ~0.75 quality)
const pickGalleryAvatar = (file: File, done: (dataUrl: string) => void) => {
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 150 / Math.max(img.width, img.height));
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      done(canvas.toDataURL('image/jpeg', 0.75));
    };
    img.src = reader.result as string;
  };
  reader.readAsDataURL(file);
};

function App() {
  const [mode, setMode] = useState<Mode>('home');
  const [modal, setModal] = useState<Modal>(null);
  const [name, setName] = useState(() => { try { return localStorage.getItem('ludo_name') ?? ''; } catch { return ''; } });
  const [gender, setGender] = useState(() => { try { return localStorage.getItem('ludo_gender') ?? ''; } catch { return ''; } });
  const [avatar, setAvatar] = useState(() => { try { return localStorage.getItem('ludo_avatar') ?? ''; } catch { return ''; } });
  const [gateDone, setGateDone] = useState(() => { try { return !!(localStorage.getItem('ludo_name') && localStorage.getItem('ludo_gender') && localStorage.getItem('ludo_avatar')); } catch { return false; } });
  const [gateUrl, setGateUrl] = useState('');
  const gateGalleryRef = useRef<HTMLInputElement>(null);
  const [speed, setSpeed] = useState('Normal');
  const [sound, setSound] = useState(true);
  const [theme, setTheme] = useState<Theme>('light');
  const [secretVisible, setSecretVisible] = useState(false);
  const [password, setPassword] = useState('');
  const [matrix, setMatrix] = useState(false);
  const [matrixState, setMatrixState] = useState<MatrixState>('full');
  const [helpVisible, setHelpVisible] = useState(false);
  const [passwordError, setPasswordError] = useState(false);
  const [forcedDice, setForcedDice] = useState(0);
  const helpClickTimer = useRef<number | null>(null);
  const helpClickCount = useRef(0);

  const [roomCode, setRoomCode] = useState('');
  const [roomStatus, setRoomStatus] = useState('');
  const [roomHostId, setRoomHostId] = useState<string | null>(null);
  const [isHost, setIsHost] = useState(false);
  const myPlayerIdRef = useRef<string>(getMyPlayerId());
  const myPlayerId = myPlayerIdRef.current;
  const [myColor, setMyColor] = useState<Color | null>(null);
  const [roomPlayers, setRoomPlayers] = useState<RoomPlayer[]>([]);
  const [roomCheatConfig, setRoomCheatConfig] = useState<Record<string, { unlimitedSix?: boolean; forcedNumber?: number | null; updatedAt?: number }> | null>(null);
  const roomRefKey = useRef<string | null>(null);
  const roomTurnId = useRef<string | null>(null);
  const queueUnsub = useRef<(() => void) | null>(null);
  const assignmentUnsub = useRef<(() => void) | null>(null);

  const [computerStep, setComputerStep] = useState(1);
  const [playerColor, setPlayerColor] = useState<Color>('blue');
  const [opponents, setOpponents] = useState(2);
  const [computerColors, setComputerColors] = useState<Color[]>(['red', 'yellow']);
  const [passPlayers, setPassPlayers] = useState<Color[]>(['red', 'yellow']);

  // Game state
  const [gameMode, setGameMode] = useState<GameMode>('pass');
  const [activeColors, setActiveColors] = useState<Color[]>(colorOrder);
  const [turn, setTurn] = useState<Color>('blue');
  const [dice, setDice] = useState<number>(0);
  const [rolling, setRolling] = useState(false);
  const [phase, setPhase] = useState<GamePhase>('roll');
  const [pawns, setPawns] = useState<Pawns>(initialPawns);
  const [legalPawns, setLegalPawns] = useState<number[]>([]);
  const [winner, setWinner] = useState<Color | null>(null);
  const [diceAnim, setDiceAnim] = useState(false);

  const [unlimited, setUnlimited] = useState(false);
  const [applyMe, setApplyMe] = useState(true);
  const [applyOpponents, setApplyOpponents] = useState(false);
  const [selectedOpponents, setSelectedOpponents] = useState<string[]>([]);
  const [drag, setDrag] = useState(false);
  const [hDrag, setHDrag] = useState(false);
  const matrixRef = useRef<HTMLDivElement>(null);
  const hIconRef = useRef<HTMLDivElement>(null);
  const matrixDragData = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const hIconDragData = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const dragMoved = useRef(false);

  // Online matchmaking
  const [matchTimer, setMatchTimer] = useState(0);
  const [matchPlayers, setMatchPlayers] = useState(1);
  const [countdownEndsAt, setCountdownEndsAt] = useState<number | null>(null);
  const matchTimerRef = useRef<number | null>(null);
  const roomUnsub = useRef<(() => void) | null>(null);

  // Smooth drag: direct DOM transform manipulation (no React re-renders per move)
  useEffect(() => {
    if (!drag) return;
    const move = (event: PointerEvent) => {
      const d = matrixDragData.current; if (!d) return;
      const dx = event.clientX - d.startX;
      const dy = event.clientY - d.startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragMoved.current = true;
      const el = matrixRef.current; if (el) el.style.transform = `translate3d(${d.origX + dx}px, ${d.origY + dy}px, 0)`;
    };
    const up = () => { matrixDragData.current = null; setDrag(false); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  }, [drag]);

  useEffect(() => {
    if (!hDrag) return;
    const move = (event: PointerEvent) => {
      const d = hIconDragData.current; if (!d) return;
      const dx = event.clientX - d.startX;
      const dy = event.clientY - d.startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragMoved.current = true;
      const el = hIconRef.current; if (el) el.style.transform = `translate3d(${d.origX + dx}px, ${d.origY + dy}px, 0)`;
    };
    const up = () => { hIconDragData.current = null; setHDrag(false); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  }, [hDrag]);

  // Online rooms are stored under publicRooms/, friends rooms under rooms/
  const roomPath = (key: string) => (key.startsWith('pub_') ? `publicRooms/${key}` : `rooms/${key}`);

  // Shared room subscription: game state + live cheat menu sync for every device
  const subscribeRoom = useCallback((key: string, gameMode: GameMode) => {
    if (!db) return;
    const roomRef = ref(db, roomPath(key));
    const handler = (snapshot: { val: () => RoomState | null }) => {
      const data = snapshot.val();
      if (!data) return;
      const players: RoomPlayer[] = Object.values(data.players ?? {});
      setRoomPlayers(players);
      setRoomHostId(data.hostId ?? null);
      setRoomCheatConfig(data.cheatTargets ?? null);
      setMatchPlayers(players.length);
      setCountdownEndsAt(data.countdownEndsAt ?? null);
      setMatchTimer(data.countdownEndsAt ? Math.max(0, Math.ceil((data.countdownEndsAt - Date.now()) / 1000)) : 0);
      const mine = players.find((p) => p.id === myPlayerIdRef.current);
      if (mine) setMyColor(mine.color);
      const active = activeColorsFromRoom(data);
      if (active.length > 0) setActiveColors(active);
      if (data.turn) {
        roomTurnId.current = data.turn;
        setTurn((data.players?.[data.turn]?.color ?? 'blue') as Color);
      }
      setDice(data.diceValue ?? 0);
      setRolling(!!data.diceRolling);
      if (data.phase) setPhase(data.phase);
      if (data.pawns) setPawns(data.pawns);
      setLegalPawns(data.legalPawns ?? []);
      if (data.winner !== undefined) setWinner(data.winner);
      if (data.started && mode !== 'game') startGame(active, gameMode);
    };
    onValue(roomRef, handler);
    roomUnsub.current = () => off(roomRef, 'value', handler);
  }, [mode]);

  // Local ticker for the synced Play Online countdown display
  useEffect(() => {
    if (countdownEndsAt === null || mode === 'game') return;
    const tick = () => setMatchTimer(Math.max(0, Math.ceil((countdownEndsAt - Date.now()) / 1000)));
    tick();
    const interval = window.setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [countdownEndsAt, mode]);

  useEffect(() => {
    if (!db || !roomRefKey.current) return;
    const cheatRef = ref(db, `${roomPath(roomRefKey.current)}/cheatTargets`);
    const handler = (snapshot: { val: () => Record<string, { unlimitedSix?: boolean; forcedNumber?: number | null; updatedAt?: number }> | null }) => {
      setRoomCheatConfig(snapshot.val() ?? null);
    };
    onValue(cheatRef, handler);
    return () => off(cheatRef, 'value', handler);
  }, [roomRefKey.current, mode]);

  // Disconnect handling: mark this device's player offline via onDisconnect
  useEffect(() => {
    if (!db || !roomRefKey.current) return;
    const onlineRef = ref(db, `${roomPath(roomRefKey.current)}/players/${myPlayerIdRef.current}/online`);
    onDisconnect(onlineRef).set(false).catch(() => {});
  }, [roomRefKey.current]);

  // Persist profile to localStorage
  useEffect(() => {
    try { localStorage.setItem('ludo_name', name); localStorage.setItem('ludo_gender', gender); if (avatar) localStorage.setItem('ludo_avatar', avatar); else localStorage.removeItem('ludo_avatar'); } catch { /* storage unavailable */ }
  }, [name, gender, avatar]);

  // Sync profile (gender, avatar) into the current multiplayer room
  useEffect(() => {
    if (!db || !roomRefKey.current) return;
    update(ref(db, `${roomPath(roomRefKey.current)}/players/${myPlayerId}`), { gender, avatar: avatar || genderAvatar(gender) }).catch(() => {});
  }, [avatar, gender]);

  const pushRoomState = useCallback((partial: Record<string, unknown>) => {
    if (!db || !roomRefKey.current) return;
    update(ref(db, roomPath(roomRefKey.current)), partial).catch(() => {});
  }, []);

  const startGame = (selected: Color[], mode: GameMode) => {
    setGameMode(mode);
    setActiveColors(selected);
    setTurn(selected[0] ?? 'blue');
    const fresh = initialPawns();
    setPawns(fresh);
    setDice(0);
    setPhase('roll');
    setLegalPawns([]);
    setWinner(null);
    setMode('game');
    setModal(null);
  };

  const computeDice = useCallback((cheatPlayerId?: string): number => {
    const cheatId = cheatPlayerId ?? myPlayerId;
    if (roomRefKey.current) {
      // The live Firebase cheat state for the rolling player decides the roll first
      const mine = roomCheatConfig?.[cheatId];
      if (mine?.unlimitedSix) return 6;
      const forcedForMe = mine?.forcedNumber ?? undefined;
      if (forcedForMe !== undefined && forcedForMe >= 1 && forcedForMe <= 6) {
        // Consume the forced number after this one roll; unlimited stays until toggled off
        update(ref(db, `${roomPath(roomRefKey.current)}/cheatTargets/${cheatId}`), { forcedNumber: null, updatedAt: Date.now() }).catch(() => {});
        return forcedForMe;
      }
      return Math.floor(Math.random() * 6) + 1;
    }
    const isMyTurn = myColor === turn;
    const targetMe = matrix && applyMe && isMyTurn;
    const targetOpp = matrix && applyOpponents && !isMyTurn;
    if (matrix && (targetMe || targetOpp)) {
      if (unlimited) return 6;
      if (forcedDice > 0) {
        const result = forcedDice;
        setForcedDice(0);
        return result;
      }
    }
    return Math.floor(Math.random() * 6) + 1;
  }, [matrix, applyMe, applyOpponents, unlimited, forcedDice, turn, myColor, roomCheatConfig, myPlayerId]);

  // Cheat menu targets: me (Apply to Me) + every highlighted opponent (Apply to Opponents)
  const cheatTargets = useCallback((): string[] => {
    if (!roomRefKey.current) return [];
    const targets: string[] = [];
    if (applyMe) targets.push(myPlayerId);
    if (applyOpponents) targets.push(...selectedOpponents);
    return targets;
  }, [applyMe, applyOpponents, selectedOpponents, myPlayerId]);

  const handleSetForcedDice = useCallback((value: number) => {
    setForcedDice(value);
    const key = roomRefKey.current;
    if (!db || !key) return;
    const targets = cheatTargets();
    if (!targets.length) return;
    const write: Record<string, { unlimitedSix: boolean; forcedNumber: number | null; updatedAt: number }> = {};
    targets.forEach((id) => { write[id] = { unlimitedSix: false, forcedNumber: value, updatedAt: Date.now() }; });
    update(ref(db, `${roomPath(key)}/cheatTargets`), write).catch(() => {});
  }, [cheatTargets]);

  const handleSetUnlimited = useCallback((value: boolean) => {
    setUnlimited(value);
    const key = roomRefKey.current;
    if (!db || !key) return;
    const targets = cheatTargets();
    if (!targets.length) return;
    const write: Record<string, { unlimitedSix: boolean; forcedNumber: number | null; updatedAt: number }> = {};
    targets.forEach((id) => { write[id] = { unlimitedSix: value, forcedNumber: null, updatedAt: Date.now() }; });
    update(ref(db, `${roomPath(key)}/cheatTargets`), write).catch(() => {});
  }, [cheatTargets]);

  const passTurn = useCallback((fromColor: Color, extra: boolean, pawnsNow: Pawns) => {
    if (!roomRefKey.current) return;
    const roomRef = ref(db, roomPath(roomRefKey.current));
    get(roomRef).then((snap) => {
      const data = snap.val() as RoomState | null;
      if (!data) return;
      const order: string[] = data.turnOrder ?? [];
      const currentId = order.find((id) => data.players?.[id]?.color === fromColor) ?? data.turn;
      const nextId = extra ? currentId : nextPlayerId(currentId, order);
      const nextColor = data.players?.[nextId]?.color ?? fromColor;
      const online = data.players?.[nextId]?.online !== false;
      const finalId = !online && !extra ? nextPlayerId(nextId, order) : nextId;
      update(roomRef, {
        turn: finalId,
        diceValue: 0,
        diceRolling: false,
        phase: 'roll' as GamePhase,
        legalPawns: [],
        pawns: pawnsNow,
        lastRolledBy: null,
        rollTimestamp: Date.now(),
      }).catch(() => {});
      setTurn((data.players?.[finalId]?.color ?? nextColor) as Color);
    }).catch(() => {});
  }, []);

  const rollDice = useCallback((botPlayerId?: string) => {
    if (rolling || phase !== 'roll' || winner) return;
    if (!roomRefKey.current) {
      // Local games (pass & play / computer): keep the original flow
      if (!activeColors.includes(turn)) return;
      setRolling(true);
      setDiceAnim(true);
      let animCount = 0;
      const animTimer = setInterval(() => {
        setDice(Math.floor(Math.random() * 6) + 1);
        animCount++;
        if (animCount >= 6) {
          clearInterval(animTimer);
          setDiceAnim(false);
          const result = computeDice();
          setDice(result);
          const legal = getLegalPawns(turn, pawns, result);
          setLegalPawns(legal);
          if (legal.length === 0) {
            window.setTimeout(() => {
              const isExtra = result === 6;
              const next = isExtra ? turn : getNextTurn(turn, activeColors);
              setTurn(next);
              setDice(0);
              setPhase('roll');
              setRolling(false);
            }, 1200);
          } else {
            setRolling(false);
            setPhase('move');
          }
        }
      }, 80);
      return;
    }
    // Online: strict turn lock — only the device whose player owns the turn may roll
    // (the host's device also rolls on behalf of online bots)
    const turnPlayerId = roomPlayers.find((p) => p.color === turn)?.id;
    const botRoll = !!botPlayerId?.startsWith('bot_') || !!turnPlayerId?.startsWith('bot_');
    if (botRoll) { if (roomHostId !== myPlayerId) return; }
    else if (roomTurnId.current !== myPlayerId || turn !== myColor) return;
    const roomRef = ref(db, roomPath(roomRefKey.current));
    const rollerId = botRoll ? (turnPlayerId ?? myPlayerId) : myPlayerId;
    setRolling(true);
    setDiceAnim(true);
    let animCount = 0;
    const animTimer = setInterval(() => {
      setDice(Math.floor(Math.random() * 6) + 1);
      animCount++;
      if (animCount >= 6) {
        clearInterval(animTimer);
        setDiceAnim(false);
        const result = computeDice(botRoll ? rollerId : undefined);
        setDice(result);
        const legal = getLegalPawns(turn, pawns, result);
        setLegalPawns(legal);
        setRolling(false);
        // Write the rolled number once so every screen sees it
        update(roomRef, {
          diceValue: result,
          diceRolling: false,
          hasRolled: true,
          lastRolledBy: rollerId,
          rollTimestamp: Date.now(),
          legalPawns: legal,
          phase: (legal.length > 0 ? 'move' : 'roll') as GamePhase,
        }).catch(() => {});
        if (legal.length === 0) {
          // No valid moves: keep the number visible briefly, then pass the turn
          window.setTimeout(() => passTurn(turn, result === 6, pawns), 1200);
        }
      }
    }, 80);
  }, [rolling, phase, winner, turn, pawns, activeColors, computeDice, myColor, myPlayerId, passTurn, roomPlayers, roomHostId]);

  const movePawnByPlayer = useCallback((color: Color, pawnIndex: number, botPlayerId?: string) => {
    if (phase !== 'move' || rolling) return;
    if (roomRefKey.current) {
      // Online: only my own color on my own turn — except the host driving bots
      const turnPlayerId = roomPlayers.find((p) => p.color === color)?.id;
      if (botPlayerId?.startsWith('bot_') || turnPlayerId?.startsWith('bot_')) {
        if (roomHostId !== myPlayerId) return;
      } else if (color !== myColor || roomTurnId.current !== myPlayerId) return;
    } else if (color !== turn || !activeColors.includes(color)) return;
    if (!legalPawns.includes(pawnIndex)) return;
    const newPawns = movePawn(color, pawnIndex, dice, pawns);
    setPawns(newPawns);
    if (roomRefKey.current) {
      const won = hasWon(color, newPawns);
      if (won) {
        pushRoomState({ pawns: newPawns, winner: color, status: 'finished' as RoomState['status'], phase: 'gameover' as GamePhase });
        setWinner(color);
        return;
      }
      setPhase('roll');
      setDice(0);
      setLegalPawns([]);
      const isExtraTurn = dice === 6;
      passTurn(color, isExtraTurn, newPawns);
      return;
    }
    setPhase('roll');
    setDice(0);
    setLegalPawns([]);
    if (hasWon(color, newPawns)) {
      setWinner(color);
      return;
    }
    const isExtraTurn = dice === 6;
    const next = isExtraTurn ? turn : getNextTurn(turn, activeColors);
    setTurn(next);
  }, [phase, turn, rolling, legalPawns, dice, pawns, activeColors, myColor, passTurn, roomPlayers, roomHostId, myPlayerId]);

  // Computer/online bot: auto-roll and auto-move (host's device drives online bots)
  useEffect(() => {
    if (mode !== 'game' || winner) return;
    const turnPlayerId = roomRefKey.current ? roomPlayers.find((p) => p.color === turn)?.id : null;
    const drivesBots = gameMode === 'computer' || (gameMode === 'online' && !!turnPlayerId?.startsWith('bot_') && roomHostId === myPlayerId);
    if (gameMode !== 'computer' && !(gameMode === 'online' && drivesBots)) return;
    if (gameMode === 'online' && !drivesBots) return;
    if (gameMode === 'computer' && !computerColors.includes(turn)) return;
    if (gameMode === 'online' && !turnPlayerId?.startsWith('bot_')) return;

    if (phase === 'roll' && !rolling) {
      const timer = window.setTimeout(() => rollDice(turnPlayerId), 700);
      return () => clearTimeout(timer);
    }
    if (phase === 'move' && legalPawns.length > 0 && !rolling) {
      const timer = window.setTimeout(() => {
        const choice = chooseComputerMove(turn, pawns, dice, legalPawns);
        movePawnByPlayer(turn, choice, turnPlayerId);
      }, 700);
      return () => clearTimeout(timer);
    }
  }, [mode, gameMode, turn, phase, rolling, legalPawns, dice, pawns, winner, computerColors, roomPlayers, roomHostId, myPlayerId, rollDice, movePawnByPlayer]);

  const showFriends = () => { setModal('friends'); setRoomStatus(''); setRoomCode(''); };

  const createRoom = () => {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    setRoomCode(code);
    setIsHost(true);
    const me: RoomPlayer = { id: myPlayerId, name, color: 'blue', online: true, joinedAt: Date.now(), gender, avatar: avatar || genderAvatar(gender) };
    setMyColor('blue');
    setRoomPlayers([me]);
    setRoomHostId(myPlayerId);
    setRoomStatus('Room created · share the code with friends');
    roomRefKey.current = code;
    roomTurnId.current = myPlayerId;
    const fresh = initialPawns();
    set(ref(db, `rooms/${code}`), {
      hostName: name,
      hostId: myPlayerId,
      players: { [myPlayerId]: me },
      turnOrder: [myPlayerId],
      turn: myPlayerId,
      diceValue: 0,
      diceRolling: false,
      lastRolledBy: null,
      rollTimestamp: 0,
      phase: 'roll' as GamePhase,
      legalPawns: [],
      pawns: fresh,
      started: false,
      status: 'waiting',
      winner: null,
    } satisfies RoomState).catch(() => setRoomStatus('Room created locally · online sync unavailable'));
    // Live lobby: slots update on every screen the moment players join
    subscribeRoom(code, 'friends');
  };

  const joinRoom = async () => {
    if (roomCode.length !== 6) return;
    const roomRef = ref(db, `rooms/${roomCode}`);
    try {
      const snapshot = await get(roomRef);
      const data = snapshot.val() as RoomState | null;
      if (!data) { setRoomStatus('Invalid Room Code'); return; }
      if (data.started) { setRoomStatus('Game already started'); return; }
      // Atomically append this device to the join order; position decides color
      const result = await runTransaction(ref(db, `rooms/${roomCode}/turnOrder`), (order: string[] | null) => {
        const list = order ?? [];
        if (list.length >= 4 || list.includes(myPlayerId)) return undefined;
        return [...list, myPlayerId];
      });
      const joinedOrder = result.snapshot.val() as string[] | null;
      if (!joinedOrder || !joinedOrder.includes(myPlayerId)) { setRoomStatus('Room Full'); return; }
      const idx = joinedOrder.indexOf(myPlayerId);
      const color = colorOrder[idx];
      roomRefKey.current = roomCode;
      roomTurnId.current = data.turn;
      setIsHost(false);
      setRoomHostId(data.hostId ?? null);
      const me: RoomPlayer = { id: myPlayerId, name, color, online: true, joinedAt: Date.now(), gender, avatar: avatar || genderAvatar(gender) };
      setMyColor(color);
      setRoomStatus(`Joined as ${colors[color].label}`);
      await update(ref(db, `rooms/${roomCode}/players/${myPlayerId}`), me);
      const onlineRef = ref(db, `rooms/${roomCode}/players/${myPlayerId}/online`);
      onDisconnect(onlineRef).set(false).catch(() => {});
      // Live lobby: slots update on every screen the moment players join
      subscribeRoom(roomCode, 'friends');
    } catch { setRoomStatus('Connection error'); }
  };

  const handleHelpClick = () => {
    helpClickCount.current += 1;
    const count = helpClickCount.current;

    if (count >= 2) {
      if (helpClickTimer.current) { clearTimeout(helpClickTimer.current); helpClickTimer.current = null; }
      helpClickCount.current = 0;
      setSecretVisible(true);
      return;
    }
  };

  const verifyPassword = () => {
    if (password === '12157') { setMatrix(true); setMatrixState('full'); setModal(null); setPassword(''); setSecretVisible(false); setPasswordError(false); }
    else { setPasswordError(true); setPassword(''); window.setTimeout(() => setPasswordError(false), 1500); }
  };

  const leaveOnlineQueue = () => {
    if (queueUnsub.current) { queueUnsub.current(); queueUnsub.current = null; }
    if (assignmentUnsub.current) { assignmentUnsub.current(); assignmentUnsub.current = null; }
    if (roomUnsub.current) { roomUnsub.current(); roomUnsub.current = null; }
  };

  // Distinct random bot names for auto-fill seats
  const botNames = ['Hamza', 'Layla', 'Omar', 'Zara', 'Yusuf', 'Mona', 'Ali', 'Noor'];
  const pickBotNames = (count: number, taken: string[]): string[] => {
    const pool = botNames.filter((n) => !taken.includes(n)).sort(() => Math.random() - 0.5);
    return pool.slice(0, count);
  };

  // "Play Online": join a fresh open room (waiting, <4 players, created <60s ago)
  // or create one; when the 20s countdown ends, bots fill the remaining seats
  const startMatchmaking = async () => {
    setModal('online');
    setMatchTimer(20);
    setMatchPlayers(1);
    setIsHost(false);
    const me = (color: Color): RoomPlayer => ({ id: myPlayerId, name, color, online: true, joinedAt: Date.now(), gender, avatar: avatar || genderAvatar(gender), isBot: false });
    try {
      const snap = await get(ref(db, 'rooms'));
      const rooms = (snap.val() ?? {}) as Record<string, RoomState>;
      const open = Object.entries(rooms).find(([, r]) =>
        r?.mode === 'online' && r.status === 'waiting' && r.createdAt && Date.now() - r.createdAt < 60000
        && Object.keys(r.players ?? {}).length < 4 && !Object.keys(r.players ?? {}).includes(myPlayerId)
      );
      if (open) {
        const [code, data] = open;
        const used = Object.values(data.players ?? {}).map((p) => p.color);
        const color = colorOrder.find((c) => !used.includes(c)) ?? 'blue';
        roomRefKey.current = code;
        roomTurnId.current = data.turn;
        setMyColor(color);
        await update(ref(db, `rooms/${code}/players/${myPlayerId}`), me(color));
        onDisconnect(ref(db, `rooms/${code}/players/${myPlayerId}/online`)).set(false).catch(() => {});
      } else {
        const code = `pub_${Math.floor(100000 + Math.random() * 900000)}`;
        roomRefKey.current = code;
        setIsHost(true);
        setMyColor('blue');
        await set(ref(db, `rooms/${code}`), {
          hostName: name,
          hostId: myPlayerId,
          mode: 'online' as const,
          status: 'waiting',
          createdAt: Date.now(),
          countdownEndsAt: Date.now() + 20000,
          players: { [myPlayerId]: me('blue') },
          turnOrder: [myPlayerId],
          turn: myPlayerId,
          currentTurn: myPlayerId,
          diceValue: 0,
          diceRolling: false,
          lastRolledBy: null,
          rollTimestamp: 0,
          phase: 'roll' as GamePhase,
          legalPawns: [],
          pawns: initialPawns(),
          started: false,
          winner: null,
        } satisfies RoomState);
        onDisconnect(ref(db, `rooms/${code}/players/${myPlayerId}/online`)).set(false).catch(() => {});
      }
      subscribeRoom(roomRefKey.current, 'online');
    } catch {
      setRoomStatus('Connection error');
    }
  };

  // Countdown expiry: 4 humans start instantly; otherwise bots fill to 4 and start
  useEffect(() => {
    if (countdownEndsAt === null || mode === 'game' || modal !== 'online') return;
    const key = roomRefKey.current;
    if (!db || !key) return;
    const fillBotsAndStart = () => {
      const roomRef = ref(db, roomPath(key));
      get(roomRef).then((snap) => {
        const data = snap.val() as RoomState | null;
        if (!data || data.status === 'playing' || data.started) return;
        const players = Object.values(data.players ?? {}).filter((p) => p.online !== false);
        if (players.length >= 2) {
          const freeColors = colorOrder.filter((c) => !players.some((p) => p.color === c));
          const names = pickBotNames(4 - players.length, players.map((p) => p.name));
          const seats: Record<string, RoomPlayer> = {};
          freeColors.slice(0, 4 - players.length).forEach((color, idx) => {
            const botId = `bot_${Math.random().toString(36).slice(2, 10)}`;
            seats[botId] = { id: botId, name: names[idx] ?? `Bot ${idx + 1}`, color, online: true, joinedAt: Date.now(), isBot: true, avatar: genderAvatar(Math.random() < 0.5 ? 'Male' : 'Female') };
          });
          const firstId = data.turnOrder?.[0] ?? myPlayerId;
          update(roomRef, { players: { ...data.players, ...seats }, currentTurn: firstId, turn: firstId, started: true, status: 'playing' }).catch(() => {});
        } else {
          // Alone in the lobby: reset the countdown and start as soon as someone joins
          set(ref(db, `${roomPath(key)}/countdownEndsAt`), Date.now() + 20000).catch(() => {});
        }
      }).catch(() => {});
    };
    const left = Math.max(0, Math.ceil((countdownEndsAt - Date.now()) / 1000));
    setMatchTimer(left);
    if (left <= 0) { fillBotsAndStart(); return; }
    const timer = window.setTimeout(fillBotsAndStart, left * 1000);
    return () => clearTimeout(timer);
  }, [countdownEndsAt, mode, modal, myPlayerId]);

  const finishMatchmaking = () => {
    // Any player can press Start Now once 2+ have gathered — everyone follows
    if (roomRefKey.current && roomPlayers.length >= 2) {
      update(ref(db, roomPath(roomRefKey.current)), { started: true, status: 'playing' }).catch(() => {});
    }
  };

  const cancelMatchmaking = () => {
    leaveOnlineQueue();
    roomRefKey.current = null;
    setModal(null);
    setMatchPlayers(1);
  };

  const startRoomGame = () => {
    if (roomRefKey.current) {
      // Only joined players are active; turnOrder already holds the join order
      update(ref(db, roomPath(roomRefKey.current)), { started: true, status: 'playing' }).catch(() => {});
    }
  };
  const exitGame = () => {
    if (roomRefKey.current && db) {
      // Clean up room on exit; host removes entirely, others go offline
      if (isHost) remove(ref(db, roomPath(roomRefKey.current))).catch(() => {});
      else set(ref(db, `${roomPath(roomRefKey.current)}/players/${myPlayerId}/online`), false).catch(() => {});
    }
    roomRefKey.current = null;
    setMode('home');
    setWinner(null);
  };

  const playerLabel = (color: Color) => {
    if (gameMode === 'computer') {
      if (color === playerColor) return 'Player 1';
      const computerIndex = computerColors.indexOf(color);
      return computerIndex >= 0 ? `Computer ${computerIndex + 1}` : `${colors[color].label} Player`;
    }
    const player = roomPlayers.find((p) => p.color === color);
    if (player) return player.id === myPlayerId ? name : player.name;
    return `${colors[color].label} Player`;
  };

  return (
    <main className={`app-shell theme-${theme}`}>
      {!gateDone ? (
        <section className="home-screen">
          <div className="home-glow glow-one" /><div className="home-glow glow-two" />
          <header className="home-header"><div className="brand-mark"><Sparkles size={16} /></div><span className="header-brand">HAMOOD LUDO</span></header>
          <div className="hero-copy"><div className="eyebrow">SET UP YOUR PROFILE</div><h1><em>Welcome</em></h1><p>Enter your name, pick your gender, and choose an avatar to start playing.</p></div>
          <div className="profile-panel">
            <label>ENTER YOUR NAME</label><div className="input-wrap"><Pencil size={15} /><input value={name} onChange={(event) => setName(event.target.value)} /></div>
            <label>SELECT GENDER</label><div className="gender-grid">{['Male', 'Female'].map((value) => <button key={value} className={gender === value ? 'choice active' : 'choice'} onClick={() => { setGender(value); setAvatar(''); }}>{value}</button>)}</div>
            <label>CHOOSE YOUR AVATAR</label>
            <div className="gate-avatars">
              {[0, 1, 2].map((variant) => <button key={variant} className={avatar === genderAvatar(gender, variant) ? 'gate-avatar selected' : 'gate-avatar'} onClick={() => setAvatar(genderAvatar(gender || 'Male', variant))}><img src={genderAvatar(gender || 'Male', variant)} alt={`Avatar ${variant + 1}`} /></button>)}
            </div>
            <div className="avatar-actions">
              <button className="setting-row" onClick={() => gateGalleryRef.current?.click()}><span><ImageIcon size={17} /> From Gallery</span></button>
              <input ref={gateGalleryRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={(event) => { const file = event.target.files?.[0]; if (file) pickGalleryAvatar(file, setAvatar); event.target.value = ''; }} />
              <div className="input-wrap"><Globe2 size={15} /><input placeholder="Paste a web image URL" value={gateUrl} onChange={(event) => setGateUrl(event.target.value)} /></div>
              {gateUrl.trim() && <button className="primary-button" onClick={() => setAvatar(gateUrl.trim())}>Use Web Photo</button>}
            </div>
            <div className="avatar-preview"><img src={avatar || genderAvatar(gender || 'Male')} alt="Avatar preview" /><span>{avatar ? 'Your avatar' : 'Pick an avatar above'}</span></div>
            <button className="primary-button" disabled={!name.trim() || !gender || !avatar} onClick={() => setGateDone(true)}>Enter Game</button>
          </div>
        </section>
      ) : mode === 'home' ? (
        <section className="home-screen">
          <div className="home-glow glow-one" /><div className="home-glow glow-two" />
          <header className="home-header"><div className="brand-mark"><Sparkles size={16} /></div><span className="header-brand">HAMOOD LUDO</span><button className="icon-button" onClick={() => setModal('settings')} aria-label="Open settings"><Settings size={21} /></button></header>
          <div className="hero-copy"><div className="eyebrow">THE CLASSIC · REIMAGINED</div><h1><span className="title-gradient">HAMOOD</span><br /><em>LUDO</em></h1><p>Roll your way to victory.</p></div>
          <div className="profile-panel"><label>ENTER PROFILE NAME</label><div className="input-wrap"><Pencil size={15} /><input value={name} onChange={(event) => setName(event.target.value)} /></div><label>SELECT GENDER</label><div className="gender-grid">{['Male', 'Female'].map((value) => <button key={value} className={gender === value ? 'choice active' : 'choice'} onClick={() => setGender(value)}>{value}</button>)}</div></div>
          <div className="mode-list">
            <ModeButton icon={<Globe2 />} title="Play Online" subtitle="Find players around the world" onClick={startMatchmaking} />
            <ModeButton icon={<Users />} title="Play with Friends" subtitle="Create or join a private room" onClick={showFriends} />
            <ModeButton icon={<Smartphone />} title="Pass & Play" subtitle="Share one screen with friends" onClick={() => setModal('pass')} />
            <ModeButton icon={<Bot />} title="Play with Computer" subtitle="Practice against smart bots" onClick={() => { setComputerStep(1); setModal('computer'); }} />
          </div>
          <div className="home-footer"><span><Shield size={14} /> Fair play, always</span><button onClick={() => setModal('settings')}><SlidersHorizontal size={14} /> Game settings</button></div>
        </section>
      ) : (
        <GameBoard
          name={name}
          gender={gender}
          turn={turn}
          dice={dice}
          rolling={rolling}
          phase={phase}
          pawns={pawns}
          legalPawns={legalPawns}
          activeColors={activeColors}
          winner={winner}
          playerLabel={playerLabel}
          avatarFor={(color) => roomRefKey.current ? (roomPlayers.find((p) => p.color === color)?.avatar || null) : null}
          gameMode={gameMode}
          computerColors={computerColors}
          playerColor={playerColor}
          onRoll={rollDice}
          onMovePawn={movePawnByPlayer}
          onBack={exitGame}
          onSettings={() => setModal('settings')}
          diceAnim={diceAnim}
        />
      )}

      {modal === 'settings' && <SettingsModal name={name} setName={setName} gender={gender} setGender={setGender} avatar={avatar} setAvatar={setAvatar} speed={speed} setSpeed={setSpeed} sound={sound} setSound={setSound} theme={theme} setTheme={setTheme} secretVisible={secretVisible} setSecretVisible={setSecretVisible} password={password} setPassword={setPassword} onVerify={verifyPassword} onRules={() => { setModal(null); setHelpVisible(true); }} onHelpClick={handleHelpClick} onClose={() => setModal(null)} passwordError={passwordError} />}
      {modal === 'friends' && <FriendsModal roomCode={roomCode} setRoomCode={setRoomCode} roomStatus={roomStatus} roomPlayers={roomPlayers} myPlayerId={myPlayerId} hostId={roomHostId} onCreate={createRoom} onJoin={joinRoom} onStart={startRoomGame} onClose={() => setModal(null)} />}
      {modal === 'pass' && <PassModal selected={passPlayers} setSelected={setPassPlayers} onStart={() => startGame(passPlayers, 'pass')} onClose={() => setModal(null)} />}
      {modal === 'computer' && <ComputerModal step={computerStep} setStep={setComputerStep} playerColor={playerColor} setPlayerColor={setPlayerColor} opponents={opponents} setOpponents={setOpponents} selected={computerColors} setSelected={setComputerColors} onStart={() => startGame([playerColor, ...computerColors], 'computer')} onClose={() => setModal(null)} />}
      {modal === 'online' && <OnlineModal timer={matchTimer} roster={roomPlayers} onCancel={cancelMatchmaking} onForceStart={finishMatchmaking} onClose={() => setModal(null)} />}
      {helpVisible && <RulesModal onClose={() => setHelpVisible(false)} />}

      {mode === 'game' && matrix && matrixState === 'full' && (
        <MatrixPanel matrixRef={matrixRef} startMatrixDrag={(e) => { const el = matrixRef.current; const rect = el?.getBoundingClientRect(); const t = el?.style.transform.match(/translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px/); matrixDragData.current = { startX: e.clientX, startY: e.clientY, origX: t ? +t[1] : 0, origY: t ? +t[2] : 0 }; dragMoved.current = false; if (rect && !t) el!.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`; setDrag(true); }} onClose={() => setMatrix(false)} onMinimize={() => setMatrixState('minimized')} forcedDice={forcedDice} setForcedDice={setForcedDice} onSetForcedDice={handleSetForcedDice} unlimited={unlimited} setUnlimited={setUnlimited} onSetUnlimited={handleSetUnlimited} applyMe={applyMe} setApplyMe={setApplyMe} applyOpponents={applyOpponents} setApplyOpponents={(v) => { setApplyOpponents(v); if (!v) setSelectedOpponents([]); }} multiOpponents={!!roomRefKey.current} opponents={roomPlayers.filter((p) => p.id !== myPlayerId)} forcedOpponents={selectedOpponents} onToggleOpponent={(id) => setSelectedOpponents((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])} />
      )}
      {mode === 'game' && matrix && matrixState === 'minimized' && (
        <MatrixHIcon hIconRef={hIconRef} startHDrag={(e) => { const el = hIconRef.current; const rect = el?.getBoundingClientRect(); const t = el?.style.transform.match(/translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px/); hIconDragData.current = { startX: e.clientX, startY: e.clientY, origX: t ? +t[1] : 0, origY: t ? +t[2] : 0 }; dragMoved.current = false; if (rect && !t) el!.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`; setHDrag(true); }} onOpen={() => { if (!dragMoved.current) setMatrixState('full'); }} />
      )}
    </main>
  );
}

function ModeButton({ icon, title, subtitle, onClick }: { icon: React.ReactNode; title: string; subtitle: string; onClick: () => void }) {
  return <button className="mode-button" onClick={onClick}><span className="mode-icon">{icon}</span><span><strong>{title}</strong><small>{subtitle}</small></span><ChevronRight size={18} /></button>;
}

function SettingsModal(props: { name: string; setName: (v: string) => void; gender: string; setGender: (v: string) => void; avatar: string; setAvatar: (v: string) => void; speed: string; setSpeed: (v: string) => void; sound: boolean; setSound: (v: boolean) => void; theme: Theme; setTheme: (v: Theme) => void; secretVisible: boolean; setSecretVisible: (v: boolean) => void; password: string; setPassword: (v: string) => void; onVerify: () => void; onRules: () => void; onHelpClick: () => void; onClose: () => void; passwordError: boolean }) {
  const passwordRef = useRef<HTMLInputElement>(null);
  const [urlDraft, setUrlDraft] = useState('');
  const [urlFailed, setUrlFailed] = useState(false);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (props.secretVisible) passwordRef.current?.focus(); }, [props.secretVisible]);

  // Compress a picked image into a compact Data URL via canvas (max 150x150, ~0.75 quality)
  const handleGalleryPick = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, 150 / Math.max(img.width, img.height));
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        props.setAvatar(canvas.toDataURL('image/jpeg', 0.75));
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  };

  // Empty avatar = auto gender-based default; failed web URLs fall back to it
  const currentAvatar = props.avatar || genderAvatar(props.gender);
  return <ModalFrame title="GAME SETTINGS" onClose={props.onClose}><label>EDIT PROFILE NAME</label><div className="input-wrap"><Pencil size={15} /><input value={props.name} onChange={(event) => props.setName(event.target.value)} /></div><label>CHANGE GENDER</label><div className="gender-grid">{['Male', 'Female'].map((value) => <button key={value} className={props.gender === value ? 'choice active' : 'choice'} onClick={() => { props.setGender(value); props.setAvatar(''); }}>{value}</button>)}</div><label>AVATAR</label><div className="avatar-preview"><img src={urlDraft.trim() || currentAvatar} alt="Avatar preview" onError={(e) => { const el = e.target as HTMLImageElement; if (urlDraft.trim()) { setUrlFailed(true); el.src = currentAvatar; } else { el.src = genderAvatar(props.gender); } }} /><span>{urlDraft.trim() ? 'Web preview' : 'Your avatar'}</span></div><div className="avatar-actions"><button className="setting-row" onClick={() => galleryInputRef.current?.click()}><span><ImageIcon size={17} /> From Gallery</span></button><input ref={galleryInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={(event) => { const file = event.target.files?.[0]; if (file) handleGalleryPick(file); event.target.value = ''; }} /><div className="input-wrap"><Globe2 size={15} /><input placeholder="Paste a web image URL" value={urlDraft} onChange={(event) => { setUrlDraft(event.target.value); setUrlFailed(false); }} /></div><button className="primary-button" disabled={!urlDraft.trim()} onClick={() => { setUrlFailed(false); props.setAvatar(urlDraft.trim()); }}>Use Web Photo</button>{urlFailed && <p className="password-error">That image could not load · keeping your gender avatar</p>}{props.avatar && <button className="text-button" onClick={() => props.setAvatar('')}>Reset to default avatar</button>}</div><label>GAME SPEED</label><div className="speed-grid">{['Normal', 'Fast', 'Turbo'].map((value) => <button key={value} className={props.speed === value ? 'choice active' : 'choice'} onClick={() => props.setSpeed(value)}>{value}</button>)}</div><button className="setting-row" onClick={() => props.setSound(!props.sound)}><span>{props.sound ? <Volume2 size={17} /> : <VolumeX size={17} />} Sound Effects</span><Toggle active={props.sound} /></button><button className="setting-row" onClick={() => props.setTheme(props.theme === 'light' ? 'dark' : 'light')}><span>{props.theme === 'light' ? <Sun size={17} /> : <Moon size={17} />} Theme · {props.theme === 'light' ? 'Light Mode' : 'Dark Mode'}</span><Toggle active={props.theme === 'dark'} /></button><button className="guide-button" onClick={props.onRules}><BookOpen size={17} /> Rules & Regulations</button><button className="guide-button" onClick={props.onHelpClick}><CircleHelp size={17} /> Help & Guide</button>{props.secretVisible && <div className="secret-area"><div className="input-wrap"><KeyRound size={15} /><input ref={passwordRef} type="password" maxLength={5} placeholder="Enter 5-digit passcode" value={props.password} onChange={(event) => props.setPassword(event.target.value.replace(/\D/g, ''))} onKeyDown={(event) => { if (event.key === 'Enter') props.onVerify(); }} /></div>{props.passwordError && <p className="password-error">wrong password</p>}<button className="primary-button" onClick={props.onVerify}>Verify</button></div>}</ModalFrame>;
}

function FriendsModal({ roomCode, setRoomCode, roomStatus, roomPlayers, myPlayerId, hostId, onCreate, onJoin, onStart, onClose }: { roomCode: string; setRoomCode: (v: string) => void; roomStatus: string; roomPlayers: RoomPlayer[]; myPlayerId: string; hostId: string | null; onCreate: () => void; onJoin: () => void; onStart: () => void; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const slotsFilled = roomPlayers.length;
  const amHost = !!hostId && myPlayerId === hostId;
  const copyCode = () => { navigator.clipboard?.writeText(roomCode).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); }).catch(() => {}); };
  return <ModalFrame title="PLAY WITH FRIENDS" onClose={onClose}><div className="connection-pill"><span className="pulse-dot" /> Cross-city rooms are live</div><button className="room-action" onClick={onCreate}><span className="room-icon">#</span><span><b>Create Room</b><small>Host a private game · you are Blue</small></span><ChevronRight size={17} /></button><div className="or-line"><span>OR</span></div><div className="room-input"><KeyRound size={17} /><input maxLength={6} placeholder="Enter 6-digit room code" value={roomCode} onChange={(event) => setRoomCode(event.target.value.replace(/\D/g, ''))} /><button onClick={onJoin}>Join</button></div>{(roomCode || slotsFilled > 0) && <div className="room-code"><span>{amHost ? 'YOUR ROOM CODE' : 'ROOM CODE'}</span><div className="room-code-row"><strong>{roomCode}</strong><button className="copy-button" onClick={copyCode} aria-label="Copy room code"><Copy size={16} />{copied ? 'Copied' : 'Copy'}</button></div><small>{roomStatus || 'Share this code with friends'}</small><div className="room-slots">{[0, 1, 2, 3].map((slot) => <i key={slot} className={roomPlayers[slot] ? 'filled' : ''}>{roomPlayers[slot] ? `${roomPlayers[slot].name} · ${colors[roomPlayers[slot].color].label}` : `Slot ${slot + 1}`}</i>)}</div><button className="primary-button" disabled={!amHost || slotsFilled < 2} onClick={onStart}>{amHost ? (slotsFilled < 2 ? 'Host will start the game' : 'Start Game') : 'Waiting for host...'}</button></div>}</ModalFrame>;
}

function PassModal({ selected, setSelected, onStart, onClose }: { selected: Color[]; setSelected: (v: Color[]) => void; onStart: () => void; onClose: () => void }) {
  const toggle = (color: Color) => setSelected(selected.includes(color) ? selected.filter((item) => item !== color) : [...selected, color]);
  return <ModalFrame title="PASS & PLAY" onClose={onClose}><p className="modal-intro">Choose the players sharing this screen.</p><div className="color-options">{colorOrder.map((color) => <button key={color} style={{ '--tone': colors[color].hex, '--soft': colors[color].soft } as React.CSSProperties} className={selected.includes(color) ? 'color-option selected' : 'color-option'} onClick={() => toggle(color)}><span>{colors[color].label}</span><span className="radio-dot" /></button>)}</div><p className="selection-note">{selected.length} players selected · tap to toggle</p><button className="primary-button" disabled={selected.length < 2} onClick={onStart}>Start Pass & Play</button></ModalFrame>;
}

function ComputerModal({ step, setStep, playerColor, setPlayerColor, opponents, setOpponents, selected, setSelected, onStart, onClose }: { step: number; setStep: (v: number) => void; playerColor: Color; setPlayerColor: (v: Color) => void; opponents: number; setOpponents: (v: number) => void; selected: Color[]; setSelected: (v: Color[]) => void; onStart: () => void; onClose: () => void }) {
  const toggle = (color: Color) => setSelected(selected.includes(color) ? selected.filter((item) => item !== color) : selected.length < opponents ? [...selected, color] : selected);
  return <ModalFrame title={`PLAY WITH COMPUTER · STEP ${step} OF 3`} onClose={onClose}>{step === 1 && <><h3>Choose Your Color</h3><div className="color-options two-col">{colorOrder.map((color) => <button key={color} style={{ '--tone': colors[color].hex, '--soft': colors[color].soft } as React.CSSProperties} className={playerColor === color ? 'color-option selected' : 'color-option'} onClick={() => setPlayerColor(color)}><span>{colors[color].label}</span><span className="radio-dot" /></button>)}</div><button className="primary-button" onClick={() => setStep(2)}>Continue</button></>}{step === 2 && <><h3>How many computer opponents?</h3><div className="number-options">{[1, 2, 3].map((value) => <button key={value} className={opponents === value ? 'number-choice selected' : 'number-choice'} onClick={() => { setOpponents(value); setSelected([]); setStep(3); }}>{value}</button>)}</div><button className="text-button" onClick={() => setStep(1)}>Back</button></>}{step === 3 && <><h3>Select Computer Colors</h3><div className="color-options two-col">{colorOrder.filter((color) => color !== playerColor).map((color) => <button key={color} style={{ '--tone': colors[color].hex, '--soft': colors[color].soft } as React.CSSProperties} className={selected.includes(color) ? 'color-option selected' : 'color-option'} onClick={() => toggle(color)}><span>{colors[color].label}</span><span className="radio-dot" /></button>)}</div><p className="selection-note">Pick {opponents} colors · {selected.length}/{opponents}</p><button className="primary-button" disabled={selected.length !== opponents} onClick={onStart}>Start Game</button><button className="text-button" onClick={() => setStep(2)}>Back</button></>}</ModalFrame>;
}

function ModalFrame({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) { return <div className="modal-backdrop"><section className="modal-card"><div className="modal-title"><span>{title}</span><button onClick={onClose} aria-label="Close"><X size={20} /></button></div>{children}</section></div>; }
function Toggle({ active }: { active: boolean }) { return <span className={active ? 'toggle active' : 'toggle'}><i /></span>; }

function GameBoard({ name, gender, turn, dice, rolling, phase, pawns, legalPawns, activeColors, winner, playerLabel, avatarFor, gameMode, computerColors, playerColor, onRoll, onMovePawn, onBack, onSettings, diceAnim }: {
  name: string; gender: string; turn: Color; dice: number; rolling: boolean; phase: GamePhase; pawns: Pawns; legalPawns: number[]; activeColors: Color[]; winner: Color | null;
  playerLabel: (color: Color) => string; avatarFor: (color: Color) => string | null; gameMode: GameMode; computerColors: Color[]; playerColor: Color; onRoll: () => void; onMovePawn: (color: Color, pawnIndex: number) => void; onBack: () => void; onSettings: () => void; diceAnim: boolean;
}) {
  if (winner) {
    return (
      <section className="game-screen winner-screen">
        <div className="winner-card">
          <Trophy size={48} style={{ color: colors[winner].hex }} />
          <h2>{playerLabel(winner)} Wins!</h2>
          <p>Congratulations on completing the journey</p>
          <button className="primary-button" onClick={onBack}>Back to Menu</button>
        </div>
      </section>
    );
  }
  const progressMap = activeColors.reduce((acc, c) => { acc[c] = getProgress(c, pawns); return acc; }, {} as Record<Color, number>);
  const topColor = activeColors[1] ?? activeColors[0] ?? 'red';
  const bottomLeftColor = activeColors[0] ?? 'blue';
  const bottomRightColor = activeColors[2] ?? activeColors[1] ?? 'yellow';
  const isComputer = (color: Color) => gameMode === 'computer' && color !== playerColor;
  return (
    <section className="game-screen">
      <header className="game-header">
        <button className="round-button" onClick={onBack}><ArrowLeft size={20} /></button>
        <div className="header-center"><span className="header-title">HAMOOD LUDO</span><div className="turn-banner" style={{ background: colors[turn].soft, color: colors[turn].hex }}><span className="turn-pulse" style={{ background: colors[turn].hex }} />{playerLabel(turn)}'S Turn</div></div>
        <button className="round-button" onClick={onSettings}><Settings size={20} /></button>
      </header>

      <div className="game-layout">
        {activeColors.includes('red') && <div className="corner-player corner-red"><PlayerCard color="red" name={playerLabel('red')} progress={progressMap.red} active={turn === 'red'} icon={isComputer('red') ? 'computer' : 'person'} gender={gender} avatar={(gameMode === 'friends' || gameMode === 'online') ? avatarFor('red') : null} dice={turn === 'red' ? dice : undefined} onDice={() => phase === 'roll' && !rolling && onRoll()} rolling={turn === 'red' && (rolling || diceAnim)} /></div>}
        {activeColors.includes('green') && <div className="corner-player corner-green"><PlayerCard color="green" name={playerLabel('green')} progress={progressMap.green} active={turn === 'green'} icon={isComputer('green') ? 'computer' : 'person'} gender={gender} avatar={(gameMode === 'friends' || gameMode === 'online') ? avatarFor('green') : null} dice={turn === 'green' ? dice : undefined} onDice={() => phase === 'roll' && !rolling && onRoll()} rolling={turn === 'green' && (rolling || diceAnim)} /></div>}
        {activeColors.includes('blue') && <div className="corner-player corner-blue"><PlayerCard color="blue" name={playerLabel('blue')} progress={progressMap.blue} active={turn === 'blue'} icon={isComputer('blue') ? 'computer' : 'person'} gender={gender} avatar={(gameMode === 'friends' || gameMode === 'online') ? avatarFor('blue') : null} dice={turn === 'blue' ? dice : undefined} onDice={() => phase === 'roll' && !rolling && onRoll()} rolling={turn === 'blue' && (rolling || diceAnim)} /></div>}
        {activeColors.includes('yellow') && <div className="corner-player corner-yellow"><PlayerCard color="yellow" name={playerLabel('yellow')} progress={progressMap.yellow} active={turn === 'yellow'} icon={isComputer('yellow') ? 'computer' : 'person'} gender={gender} avatar={(gameMode === 'friends' || gameMode === 'online') ? avatarFor('yellow') : null} dice={turn === 'yellow' ? dice : undefined} onDice={() => phase === 'roll' && !rolling && onRoll()} rolling={turn === 'yellow' && (rolling || diceAnim)} /></div>}
        <LudoBoard pawns={pawns} turn={turn} activeColors={activeColors} legalPawns={legalPawns} phase={phase} onPawnClick={(pawnIndex) => onMovePawn(turn, pawnIndex)} />
        {phase === 'move' && <p className="move-hint">Tap a highlighted pawn to move it</p>}
      </div>

      <div className="rule-hint"><Sparkles size={14} /> {gameMode === 'computer' ? 'Bots play automatically · tap your dice & pawns' : 'Roll a 6 to release a pawn · roll again on a 6'}</div>
    </section>
  );
}

function PlayerCard({ color, name, progress, active, icon, gender, avatar, dice, onDice, rolling }: { color: Color; name: string; progress: number; active: boolean; icon: 'person' | 'computer'; gender?: string; avatar?: string | null; dice?: number; onDice?: () => void; rolling?: boolean }) {
  const [avatarFailed, setAvatarFailed] = useState(false);
  useEffect(() => setAvatarFailed(false), [avatar]);
  const showAvatar = !!avatar && !avatarFailed;
  const fallback = icon === 'computer' ? <Bot size={20} strokeWidth={2.5} /> : gender === 'Female' ? <CircleUserRound size={20} strokeWidth={2.5} /> : <UserRound size={20} strokeWidth={2.5} />;
  return <div className={active ? 'corner-card active' : 'corner-card'} style={{ '--tone': colors[color].hex, '--soft': colors[color].soft } as React.CSSProperties}><div className={showAvatar ? 'corner-avatar has-img' : 'corner-avatar'} style={showAvatar ? undefined : { background: colors[color].hex }}>{showAvatar ? <img src={avatar as string} alt="" onError={() => setAvatarFailed(true)} /> : fallback}</div><div className="corner-info"><strong>{name}</strong><span>{progress}%</span></div><div className={showAvatar ? 'corner-profile-icon has-img' : 'corner-profile-icon'} style={showAvatar ? undefined : { color: colors[color].hex }}>{showAvatar ? <img src={avatar as string} alt="" onError={() => setAvatarFailed(true)} /> : fallback}</div>{dice !== undefined && <button className={`card-dice ${rolling ? 'rolling' : ''}`} onClick={onDice} aria-label="Roll dice">{rolling ? '···' : (dice === 0 ? 'ROLL' : <DiceDots value={dice} color={colors[color].hex} />)}</button>}</div>;
}

function LudoBoard({ pawns, turn, activeColors, legalPawns, phase, onPawnClick }: { pawns: Pawns; turn: Color; activeColors: Color[]; legalPawns: number[]; phase: GamePhase; onPawnClick: (pawnIndex: number) => void }) {
  const activeSet = new Set(activeColors);
  const trackSet = new Set(trackCoords.map(([r, c]) => `${r},${c}`));
  const stretchSet = new Set<string>();
  for (const color of colorOrder) homeStretchCoords[color].forEach(([r, c]) => stretchSet.add(`${r},${c}`));
  const cellColor: Record<string, Color> = {};
  const cellSafe = new Set<string>();
  for (let i = 0; i < 52; i++) {
    const [r, c] = trackCoords[i]; cellColor[`${r},${c}`] = getTrackStartColor(i) ?? cellColor[`${r},${c}`];
    if (safeCellIndices.has(i)) cellSafe.add(`${r},${c}`);
  }
  const stretchColor: Record<string, Color> = {};
  for (const color of colorOrder) homeStretchCoords[color].forEach(([r, c]) => { stretchColor[`${r},${c}`] = color; });
  const allPawnsOnBoard: Array<{ color: Color; index: number; row: number; col: number }> = [];
  for (const color of colorOrder) {
    pawns[color].forEach((pos, index) => {
      if (pos === -1) return;
      const coord = pos === 56 ? [7, 7] : getPawnCoord(color, pos);
      if (coord) allPawnsOnBoard.push({ color, index, row: coord[0], col: coord[1] });
    });
  }
  return (
    <div className="ludo-board">
      <div className={`home-zone zone-red ${activeSet.has('red') ? '' : 'vacant'}`}><PawnBase color="red" active={activeSet.has('red')} pawns={pawns} turn={turn} legalPawns={legalPawns} phase={phase} onPawnClick={onPawnClick} /></div>
      <div className={`home-zone zone-green ${activeSet.has('green') ? '' : 'vacant'}`}><PawnBase color="green" active={activeSet.has('green')} pawns={pawns} turn={turn} legalPawns={legalPawns} phase={phase} onPawnClick={onPawnClick} /></div>
      <div className={`home-zone zone-blue ${activeSet.has('blue') ? '' : 'vacant'}`}><PawnBase color="blue" active={activeSet.has('blue')} pawns={pawns} turn={turn} legalPawns={legalPawns} phase={phase} onPawnClick={onPawnClick} /></div>
      <div className={`home-zone zone-yellow ${activeSet.has('yellow') ? '' : 'vacant'}`}><PawnBase color="yellow" active={activeSet.has('yellow')} pawns={pawns} turn={turn} legalPawns={legalPawns} phase={phase} onPawnClick={onPawnClick} /></div>
      <div className="board-grid">
        {Array.from({ length: 15 * 15 }).map((_, idx) => {
          const row = Math.floor(idx / 15); const col = idx % 15; const key = `${row},${col}`;
          const isTrack = trackSet.has(key);
          const isStretch = stretchSet.has(key);
          const isCenter = row >= 6 && row <= 8 && col >= 6 && col <= 8;
          if (!isTrack && !isStretch && !isCenter) return null;
          const startColor = cellColor[key];
          const stretchCol = stretchColor[key];
          const isSafe = cellSafe.has(key);
          const pawnsHere = allPawnsOnBoard.filter((p) => p.row === row && p.col === col);
          const classes = ['grid-cell'];
          if (isTrack) classes.push('track-cell');
          if (isStretch) classes.push('stretch-cell');
          if (isSafe) classes.push('safe-cell');
          if (startColor) classes.push(`start-${startColor}`);
          const bgStyle: React.CSSProperties = stretchCol ? { background: colors[stretchCol].light } : startColor ? { background: colors[startColor].light } : {};
          return <div key={idx} className={classes.join(' ')} style={{ gridRow: row + 1, gridColumn: col + 1, ...bgStyle }}>{isSafe && <span className="star">★</span>}{pawnsHere.length > 0 && pawnsHere.map((p) => {
            const isLegalPawn = turn === p.color && phase === 'move' && legalPawns.includes(p.index);
            return <div key={`${p.color}-${p.index}`} className={`board-pawn ${isLegalPawn ? 'legal' : ''}`} style={{ background: colors[p.color].hex, '--glow': colors[p.color].hex } as React.CSSProperties} onClick={() => isLegalPawn && onPawnClick(p.index)}>{pawnsHere.length > 1 && <span>{pawnsHere.length}</span>}</div>;
          })}</div>;
        })}
        <div className="center-triangle" />
      </div>
    </div>
  );
}

function getPawnCoord(color: Color, pos: number): [number, number] | null {
  if (pos <= 50) {
    const startIdx = { blue: 0, red: 13, green: 26, yellow: 39 }[color];
    return trackCoords[(startIdx + pos) % 52];
  }
  if (pos <= 55) return homeStretchCoords[color][pos - 51];
  return [7, 7];
}

function PawnBase({ color, active, pawns, turn, legalPawns, phase, onPawnClick }: { color: Color; active: boolean; pawns: Pawns; turn: Color; legalPawns: number[]; phase: GamePhase; onPawnClick: (pawnIndex: number) => void }) {
  if (!active) return <div className="vacant-base">VACANT</div>;
  const basePawns = pawns[color].map((pos, index) => ({ pos, index })).filter((p) => p.pos === -1);
  return (
    <div className="pawn-base">
      {basePawns.map((p) => {
        const isLegal = turn === color && phase === 'move' && legalPawns.includes(p.index);
        return <div key={p.index} className={`base-pawn ${isLegal ? 'legal' : ''}`} style={{ background: colors[color].hex, '--glow': colors[color].hex } as React.CSSProperties} onClick={() => isLegal && onPawnClick(p.index)} />;
      })}
    </div>
  );
}

function MatrixPanel({ matrixRef, startMatrixDrag, onClose, onMinimize, forcedDice, setForcedDice, onSetForcedDice, unlimited, setUnlimited, onSetUnlimited, applyMe, setApplyMe, applyOpponents, setApplyOpponents, multiOpponents, opponents, forcedOpponents, onToggleOpponent }: { matrixRef: React.RefObject<HTMLDivElement>; startMatrixDrag: (event: ReactPointerEvent<HTMLDivElement>) => void; onClose: () => void; onMinimize: () => void; forcedDice: number; setForcedDice: (v: number) => void; onSetForcedDice: (v: number) => void; unlimited: boolean; setUnlimited: (v: boolean) => void; onSetUnlimited: (v: boolean) => void; applyMe: boolean; setApplyMe: (v: boolean) => void; applyOpponents: boolean; setApplyOpponents: (v: boolean) => void; multiOpponents: boolean; opponents: RoomPlayer[]; forcedOpponents: string[]; onToggleOpponent: (id: string) => void }) {
  const showOpponents = multiOpponents && applyOpponents;
  return <div ref={matrixRef} className="matrix-panel" onClick={(event) => { const target = event.target as HTMLElement; if (!target.closest('button')) onMinimize(); }}><div className="matrix-header" onPointerDown={startMatrixDrag}><span className="drag-handle">:::</span><strong>MATRIX</strong><button onClick={onClose} aria-label="Close matrix"><X size={17} /></button></div><div className="matrix-body"><div className="matrix-numbers">{[1, 2, 3, 4, 5, 6].map((value) => <button key={value} className={forcedDice === value ? 'selected' : ''} onClick={() => onSetForcedDice(forcedDice === value ? 0 : value)}>{value}</button>)}</div><button className={unlimited ? 'matrix-action active' : 'matrix-action'} onClick={() => onSetUnlimited(!unlimited)}><Zap size={15} /> Unlimited 6 <Toggle active={unlimited} /></button><MatrixToggle label="Apply to Me" active={applyMe} setActive={setApplyMe} /><MatrixToggle label="Apply to Opponents" active={applyOpponents} setActive={setApplyOpponents} />{showOpponents && <div className="matrix-opponents">{opponents.map((player) => <button key={player.id} className={forcedOpponents.includes(player.id) ? 'matrix-opponent selected' : 'matrix-opponent'} onClick={() => onToggleOpponent(player.id)}><span className="matrix-opponent-color" style={{ background: colors[player.color].hex }} />{player.name}<i className="matrix-opponent-box" /></button>)}</div>}<p className="matrix-hint">Tap empty space to minimize</p></div></div>;
}

function MatrixHIcon({ hIconRef, startHDrag, onOpen }: { hIconRef: React.RefObject<HTMLDivElement>; startHDrag: (event: ReactPointerEvent<HTMLDivElement>) => void; onOpen: () => void }) {
  return <div ref={hIconRef} className="matrix-h-icon" onPointerDown={startHDrag} onClick={onOpen}><span>H</span></div>;
}

function MatrixToggle({ label, active, setActive }: { label: string; active: boolean; setActive: (v: boolean) => void }) { return <button className="matrix-toggle" onClick={() => setActive(!active)}><span>{label}</span><Toggle active={active} /></button>; }

function OnlineModal({ timer, roster, onCancel, onForceStart, onClose }: { timer: number; roster: RoomPlayer[]; onCancel: () => void; onForceStart: () => void; onClose: () => void }) {
  const playerCount = roster.length;
  return <ModalFrame title="FINDING PLAYERS" onClose={onClose}><div className="matchmaking-timer">{timer > 0 ? `${timer}s` : 'Starting...'}</div><div className="matchmaking-bar"><div className="matchmaking-fill" style={{ width: `${((20 - timer) / 20) * 100}%` }} /></div><p className="modal-intro">Players merge automatically · game starts when the timer ends</p><div className="room-slots">{[0, 1, 2, 3].map((slot) => <i key={slot} className={roster[slot] ? 'filled' : ''}>{roster[slot] ? `${roster[slot].name} · ${colors[roster[slot].color].label}` : 'Waiting...'}</i>)}</div><p className="selection-note">{playerCount}/4 players found</p>{playerCount >= 2 && <button className="primary-button" onClick={onForceStart}>Start Now ({playerCount} players)</button>}<button className="text-button" onClick={onCancel}>Cancel</button></ModalFrame>;
}

function RulesModal({ onClose }: { onClose: () => void }) {
  return <ModalFrame title="RULES & REGULATIONS" onClose={onClose}><div className="rules-content"><ol><li><strong>GAME OVERVIEW:</strong> The game is played by 2 to 4 players, each starting with 4 tokens in their colored Home Yard.</li><li><strong>STARTING THE GAME:</strong> A player must roll a 6 to release a token from the Home Yard onto the starting track.</li><li><strong>DICE ROLLING & SIXES:</strong> Rolling a 6 grants an extra turn.</li><li><strong>UNLIMITED SIX OPTION:</strong> Special rule option where continuous sixes can be enabled.</li><li><strong>MOVEMENT & PATHWAY:</strong> Tokens move clockwise around the main board circuit according to the exact dice roll.</li><li><strong>SAFE ZONES (STOPS):</strong> There are 8 marked Safe Zones on the board where tokens cannot be captured or cut.</li><li><strong>CAPTURING TOKENS:</strong> Landing on an opponent's token on a standard square sends it back to its Home Yard.</li><li><strong>WINNING THE GAME:</strong> The first player to navigate all 4 tokens into the central Home square wins.</li></ol></div><button className="primary-button" onClick={onClose}>Got it</button></ModalFrame>;
}

export default App;
