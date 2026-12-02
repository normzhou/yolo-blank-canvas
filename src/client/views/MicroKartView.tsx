import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  getSharedArcadeAudio,
  getSharedMusicOn,
  getSharedSfxOn,
  setSharedMusicOn,
  setSharedSfxOn,
  subscribeSharedAudio,
} from '../audio/arcadeAudio';
import {
  getSharedGamePaused,
  getSharedOverlayOpen,
  setSharedGamePaused,
  subscribeSharedGamePause,
  subscribeSharedOverlayOpen,
  toggleSharedGamePaused,
} from '../gamePause';
import {
  getSharedNetplay,
  INVITE_TIMEOUT_MS,
  type NetplayState,
} from '../netplay';
import {
  pickCountdownLanguage,
  type CountdownLanguage,
} from '../../shared/countdownLanguages';
import {
  getMicroKartPlaylistForCircuit,
} from '../../shared/arcadeMusic';
import {
  applyAuthoritativeRaceSnapshot,
  applyRemoteKartSnapshot,
  CIRCUIT_LIST,
  createRaceState,
  type AuthoritativeRaceSnapshot,
  formatCircuitTitle,
  formatRaceClock,
  getCircuit,
  getCircuitForKart,
  getKartDriverSpec,
  getKartPortraitMood,
  getMarathonStageForKart,
  getNextRaceStage,
  getRecommendedSpeedAtS,
  KART_DRIVERS,
  MARATHON_CYCLE_STAGES,
  MAX_STRAIGHT_SPEED,
  ordinalPlace,
  speedToColorHex,
  stepOnlineClientFrame,
  stepRaceState,
  toKartNetSnapshot,
  TOTAL_LAPS,
  transformPoseThroughPortal,
  type CircuitId,
  type DriverCharacterId,
  type KartNetSnapshot,
  type KartPortraitMood,
  type KartRaceFormat,
  type KartRaceMode,
  type KartRaceState,
  type MarathonHuntState,
  type ThrusterInput,
} from '../../shared/microKart';
import {
  createChaseCamera,
  renderKartViewport,
  updateChaseCamera,
  type ChaseCamera,
} from '../../games/micro-kart/renderer3d';
import { MicroKartWebGL2Renderer } from '../../games/micro-kart/rendererWebGL2';
import { MicroKartSynth } from '../../games/micro-kart/kartAudio';

const COUNTDOWN_READY_MS =
  typeof navigator !== 'undefined' && navigator.webdriver ? 180 : 950;
const COUNTDOWN_GO_MS =
  typeof navigator !== 'undefined' && navigator.webdriver ? 140 : 600;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

interface StandingEntry {
  slot: number;
  place: number;
  character: DriverCharacterId;
  driverName: string;
  isHuman: boolean;
  humanTag: string | null;
  finished: boolean;
  eliminated: boolean;
  stageIndex: number;
  circuitId: CircuitId;
  reversed: boolean;
  lapNumber: number;
  /** Exact percent of current physical track completed (`0 .. 99`). */
  trackPercent: number;
  /** Accent dot color on the vertical progress spine. */
  mapColor: string;
  /** Vertical rail position `0.0` (bottom start) -> `1.0` (top finish of lap / 8-track cycle). */
  verticalProgress: number;
  mood: KartPortraitMood;
}

interface DistantMarkerDom {
  root: HTMLDivElement;
  dist: HTMLSpanElement;
  arrow: HTMLSpanElement;
  lastText: string;
  isEdge: boolean;
}

/**
 * Updates pre-mounted 60/120fps target indicators for ALL active rivals on the same physical track:
 * - On-screen distant rivals (`>= 55m`): floating portrait overhead + `{distM}m`.
 * - Off-screen rivals (left/right blindspots, behind camera, or out of frame at ANY distance):
 *   space-fighter-style edge-of-screen pinned portrait + rotated directional arrow + `{distM}m`!
 * - Unconditionally hides any inactive/other-track/eliminated rival every frame so portraits
 *   can NEVER get stuck after portal warps or React re-renders (#432, #434, #442).
 */
function syncDistantMarkersDom(
  race: KartRaceState,
  focusSlot: number,
  cam: ChaseCamera,
  vpW: number,
  vpH: number,
  domMap: Map<DriverCharacterId, DistantMarkerDom>,
  hideAll: boolean,
): void {
  if (domMap.size === 0) return;
  const focusKart = race.karts[focusSlot] ?? race.karts[0]!;
  const circuit = getCircuitForKart(race, focusKart);
  const cosY = Math.cos(cam.yaw);
  const sinY = Math.sin(cam.yaw);
  const cosP = Math.cos(cam.pitch);
  const sinP = Math.sin(cam.pitch);
  const fx = sinY * cosP;
  const fy = sinP;
  const fz = cosY * cosP;
  const rx = cosY;
  const rz = -sinY;
  const ux = fy * rz;
  const uy = fz * rx - fx * rz;
  const uz = -fy * rx;

  const isWideSplit = vpW / Math.max(1, vpH) > 2.15;
  const baseFocal = isWideSplit
    ? Math.min(vpW * 0.58, vpH * 1.48)
    : Math.min(vpW * 0.72, vpH * 1.05);
  const focal = baseFocal * cam.fovScale;
  const cx = vpW * 0.5;
  const cy = vpH * (isWideSplit ? 0.48 : 0.52);
  const focusFx = Math.sin(focusKart.yaw);
  const focusFz = Math.cos(focusKart.yaw);

  // Safe inset frame for edge-clamped indicators (clears left rail, top HUD, and bottom steer band)
  const padLeft = Math.min(82, vpW * 0.2);
  const padRight = 28;
  const padTop = 58;
  const padBottom = Math.min(112, vpH * 0.22);
  const minX = padLeft;
  const maxX = Math.max(minX + 20, vpW - padRight);
  const minY = padTop;
  const maxY = Math.max(minY + 20, vpH - padBottom);
  const safeCx = (minX + maxX) * 0.5;
  const safeCy = (minY + maxY) * 0.5;
  const halfW = (maxX - minX) * 0.5;
  const halfH = (maxY - minY) * 0.5;

  const shown = new Set<DriverCharacterId>();
  if (!hideAll && vpW > 0 && vpH > 0) {
    for (const k of race.karts) {
      if (k.eliminated || k.slot === focusSlot) continue;
      if (race.format === 'marathon' && getCircuitForKart(race, k).id !== circuit.id) continue;
      const entry = domMap.get(k.character);
      if (!entry) continue;

      const relX = k.x - cam.x;
      const relY = k.y + 3.0 - cam.y;
      const relZ = k.z - cam.z;
      const dist3D = Math.hypot(k.x - focusKart.x, k.y - focusKart.y, k.z - focusKart.z);
      const vx = relX * rx + relZ * rz;
      const vy = relX * ux + relY * uy + relZ * uz;
      const vz = relX * fx + relY * fy + relZ * fz;

      let screenX = cx;
      let screenY = cy;
      let isOffscreen = vz <= 1.0;

      if (!isOffscreen) {
        screenX = cx + (vx / vz) * focal;
        screenY = cy - (vy / vz) * focal;
        if (screenX < minX || screenX > maxX || screenY < minY || screenY > maxY) {
          isOffscreen = true;
        }
      }

      // Close on-screen rivals (< 55m right in front of your nose) stay uncluttered
      if (!isOffscreen && dist3D < 55) continue;

      let finalX = screenX;
      let finalY = screenY;
      let arrowDeg = 0;

      if (isOffscreen) {
        // Space-fighter 3D edge ray: behind-camera rivals sweep smoothly along left -> bottom -> right edges
        let dirX: number;
        let dirY: number;
        if (vz > 1.0) {
          dirX = screenX - safeCx;
          dirY = screenY - safeCy;
        } else {
          // Project horizontal bearing (vx, vz) onto the screen edge so straight-behind = bottom-center
          const behindMag = Math.max(0.25, -vz);
          dirX = vx;
          dirY = Math.max(behindMag * 0.85, Math.abs(vx) * 0.12 + 0.35);
        }
        const absX = Math.abs(dirX);
        const absY = Math.abs(dirY);
        const scale =
          absX < 1e-4 && absY < 1e-4
            ? 1
            : Math.min(
                absX > 1e-4 ? halfW / absX : Infinity,
                absY > 1e-4 ? halfH / absY : Infinity,
              );
        finalX = Math.max(minX, Math.min(maxX, safeCx + dirX * scale));
        finalY = Math.max(minY, Math.min(maxY, safeCy + dirY * scale));
        // Arrow points outward toward the off-screen rival (`0deg` = up, `+90deg` = right)
        arrowDeg = (Math.atan2(dirY, dirX) * 180) / Math.PI + 90;
      }

      shown.add(k.character);
      if (isOffscreen) {
        entry.root.style.transform = `translate3d(${finalX.toFixed(1)}px, ${finalY.toFixed(1)}px, 0) translate(-50%, -50%)`;
        entry.arrow.style.transform = `translate(-50%, -50%) rotate(${arrowDeg.toFixed(1)}deg) translateY(-19px)`;
      } else {
        entry.root.style.transform = `translate3d(${finalX.toFixed(1)}px, ${finalY.toFixed(1)}px, 0) translate(-50%, -100%)`;
      }

      if (entry.isEdge !== isOffscreen) {
        entry.isEdge = isOffscreen;
        entry.root.classList.toggle('is-edge', isOffscreen);
        entry.root.dataset.edge = isOffscreen ? 'true' : 'false';
      }
      if (entry.root.dataset.visible !== 'true' || entry.root.style.display === 'none') {
        entry.root.style.display = 'flex';
        entry.root.style.opacity = '1';
        entry.root.dataset.visible = 'true';
      }
      const oncoming = focusFx * Math.sin(k.yaw) + focusFz * Math.cos(k.yaw) < -0.35;
      const text = `${Math.round(dist3D)}m${oncoming ? ' ↺' : ''}`;
      if (entry.lastText !== text) {
        entry.lastText = text;
        entry.dist.textContent = text;
      }
    }
  }

  // Unconditionally clear ANY character not active on this track this frame (zero stuck portraits after portals!)
  for (const [charId, entry] of domMap.entries()) {
    if (!shown.has(charId)) {
      if (entry.root.dataset.visible !== 'false' || entry.root.style.opacity !== '0') {
        entry.root.style.opacity = '0';
        entry.root.style.display = 'none';
        entry.root.dataset.visible = 'false';
        entry.root.dataset.edge = 'false';
        entry.root.classList.remove('is-edge');
        entry.isEdge = false;
      }
    }
  }
}

function KartHuntBanner({
  testId,
  hunt,
  slot,
}: {
  testId: string;
  hunt: MarathonHuntState;
  slot: number;
}) {
  if (slot !== hunt.hunterSlot && slot !== hunt.preySlot) return null;
  const isHunter = slot === hunt.hunterSlot;
  const targetLabel = `${SHORT_CIRCUIT_NAMES[hunt.targetCircuitId]}${hunt.targetReversed ? ' ↺' : ''}`;
  const text = isHunter
    ? hunt.onSameRoad
      ? `🎯 ON ${targetLabel.toUpperCase()} — PASS ${hunt.preyName.toUpperCase()} TO KO!`
      : `🎯 PORTAL LOCKED → ${hunt.preyName.toUpperCase()} (${targetLabel})`
    : `⚠️ HUNTED BY ${hunt.hunterName.toUpperCase()} — DON'T GET LAPPED!`;

  return (
    <div
      className={isHunter ? 'kart-hunt-banner is-hunter' : 'kart-hunt-banner is-prey'}
      role="status"
      aria-live="polite"
      data-testid={testId}
      data-role={isHunter ? 'hunter' : 'prey'}
    >
      {text}
    </div>
  );
}

function detectDesktopKeyboard(): boolean {
  if (typeof window === 'undefined') return true;
  const coarsePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  return !coarsePointer && window.innerWidth >= 768;
}

/**
 * Starlight-Burst-inspired expressive SVG animal portrait for Micro Kart (#406):
 * - `happy` (1st place): joyful `◠ ◠` happy-squint eyes, rosy blush & sparkling smile
 * - `normal` (2nd-3rd): bright soulful jewel eyes & warm smile
 * - `anxious` (last place while racing): worried brows, wide eyes, `:o` mouth & bobbing sweat drop
 * - `cry` (last place at finish): squishy `> <` eyes, wobbly pout & animated falling teardrops
 */
function KartDriverPortrait({
  character,
  mood,
  size = 38,
}: {
  character: DriverCharacterId;
  mood: KartPortraitMood;
  size?: number;
}) {
  const spec = getKartDriverSpec(character);
  const fur = `rgb(${spec.furPrimary[0]}, ${spec.furPrimary[1]}, ${spec.furPrimary[2]})`;
  const inner = `rgb(${spec.furSecondary[0]}, ${spec.furSecondary[1]}, ${spec.furSecondary[2]})`;
  const accent = `rgb(${spec.kartPrimary[0]}, ${spec.kartPrimary[1]}, ${spec.kartPrimary[2]})`;
  const ink = '#1e1b29';
  const moodClass =
    mood === 'anxious'
      ? 'kart-portrait-svg is-anxious'
      : mood === 'cry'
        ? 'kart-portrait-svg is-cry'
        : mood === 'happy'
          ? 'kart-portrait-svg is-happy'
          : 'kart-portrait-svg';

  return (
    <svg
      className={moodClass}
      width={size}
      height={size}
      viewBox="-24 -28 48 48"
      aria-hidden="true"
    >
      {/* Circular driver badge backdrop */}
      <circle cx="0" cy="-2" r="21" fill="rgba(16, 22, 36, 0.72)" />
      <circle cx="0" cy="-2" r="19" fill={accent} opacity="0.24" />

      <g className="kart-portrait-head">
        {/* Species-specific ears */}
        {spec.species === 'bunny' ? (
          <g>
            <ellipse cx="-7.5" cy="-16.5" rx="4.2" ry="10.2" transform="rotate(-12 -7.5 -16.5)" fill={fur} stroke={ink} strokeWidth="1.2" />
            <ellipse cx="-7.5" cy="-16.2" rx="2.1" ry="6.8" transform="rotate(-12 -7.5 -16.2)" fill="#f8a9c4" />
            <ellipse cx="7.5" cy="-16.5" rx="4.2" ry="10.2" transform="rotate(12 7.5 -16.5)" fill={fur} stroke={ink} strokeWidth="1.2" />
            <ellipse cx="7.5" cy="-16.2" rx="2.1" ry="6.8" transform="rotate(12 7.5 -16.2)" fill="#f8a9c4" />
          </g>
        ) : spec.species === 'dog' ? (
          <g>
            <ellipse cx="-13.5" cy="-2.5" rx="4.8" ry="9.2" transform="rotate(16 -13.5 -2.5)" fill={inner} stroke={ink} strokeWidth="1.2" />
            <ellipse cx="13.5" cy="-2.5" rx="4.8" ry="9.2" transform="rotate(-16 13.5 -2.5)" fill={inner} stroke={ink} strokeWidth="1.2" />
          </g>
        ) : spec.species === 'cat' ? (
          <g>
            <polygon points="-13,-7 -11,-20 -2,-12" fill={fur} stroke={ink} strokeWidth="1.2" strokeLinejoin="round" />
            <polygon points="-11,-9 -10,-16.5 -4.5,-11.5" fill="#f7a8be" />
            <polygon points="13,-7 11,-20 2,-12" fill={fur} stroke={ink} strokeWidth="1.2" strokeLinejoin="round" />
            <polygon points="11,-9 10,-16.5 4.5,-11.5" fill="#f7a8be" />
          </g>
        ) : (
          /* Fox pointed ears with dark tips */
          <g>
            <polygon points="-13.5,-6 -13,-22 -2.5,-12" fill={fur} stroke={ink} strokeWidth="1.2" strokeLinejoin="round" />
            <polygon points="-13,-22 -13.2,-15.5 -8.5,-16" fill="#3a2a24" />
            <polygon points="-11,-8.5 -11,-15 -5,-11.2" fill={inner} />
            <polygon points="13.5,-6 13,-22 2.5,-12" fill={fur} stroke={ink} strokeWidth="1.2" strokeLinejoin="round" />
            <polygon points="13,-22 13.2,-15.5 8.5,-16" fill="#3a2a24" />
            <polygon points="11,-8.5 11,-15 5,-11.2" fill={inner} />
          </g>
        )}

        {/* Girl persona ear bow / sakura blossom clip */}
        {spec.persona === 'girl' ? (
          spec.species === 'dog' ? (
            <g transform="translate(8.5, -11.5)">
              <circle cx="0" cy="-2.4" r="2.1" fill="#ffa6c6" />
              <circle cx="2.3" cy="-0.7" r="2.1" fill="#ffa6c6" />
              <circle cx="1.4" cy="1.9" r="2.1" fill="#ffa6c6" />
              <circle cx="-1.4" cy="1.9" r="2.1" fill="#ffa6c6" />
              <circle cx="-2.3" cy="-0.7" r="2.1" fill="#ffa6c6" />
              <circle cx="0" cy="0" r="1.4" fill="#ffd54f" />
            </g>
          ) : (
            <g transform="translate(8.5, -12.5) rotate(14)">
              <ellipse cx="-3.6" cy="0" rx="3.4" ry="2.2" fill={accent} stroke={ink} strokeWidth="0.9" />
              <ellipse cx="3.6" cy="0" rx="3.4" ry="2.2" fill={accent} stroke={ink} strokeWidth="0.9" />
              <circle cx="0" cy="0" r="1.7" fill="#ffd54f" stroke={ink} strokeWidth="0.8" />
            </g>
          )
        ) : null}

        {/* Rounded head silhouette */}
        <ellipse cx="0" cy="-1.5" rx="13.5" ry="12.2" fill={fur} stroke={ink} strokeWidth="1.25" />
        {/* Soft cheek muzzle patch */}
        <ellipse cx="0" cy="3.2" rx="9.2" ry="5.8" fill={inner} opacity="0.88" />

        {/* Rosy cheeks (hidden when crying) */}
        {mood !== 'cry' ? (
          <g opacity={mood === 'happy' ? 0.85 : 0.55}>
            <ellipse cx="-8.2" cy="1.8" rx="3.1" ry="1.8" fill="#ff7fa4" />
            <ellipse cx="8.2" cy="1.8" rx="3.1" ry="1.8" fill="#ff7fa4" />
          </g>
        ) : null}

        {/* Cat whiskers */}
        {spec.species === 'cat' ? (
          <g stroke={ink} strokeWidth="0.9" strokeLinecap="round" opacity="0.65">
            <line x1="-15.5" y1="0.2" x2="-10.5" y2="1.0" />
            <line x1="-15.2" y1="2.8" x2="-10.5" y2="2.5" />
            <line x1="15.5" y1="0.2" x2="10.5" y2="1.0" />
            <line x1="15.2" y1="2.8" x2="10.5" y2="2.5" />
          </g>
        ) : null}

        {/* Expressive eyes by placement mood */}
        {mood === 'happy' ? (
          <g>
            <path d="M -8.4 -2.2 Q -5.6 -6.2, -2.8 -2.2" fill="none" stroke={ink} strokeWidth="2.1" strokeLinecap="round" />
            <path d="M 2.8 -2.2 Q 5.6 -6.2, 8.4 -2.2" fill="none" stroke={ink} strokeWidth="2.1" strokeLinecap="round" />
            {/* Joyful sparkle star */}
            <path d="M 13.5 -14 L 14.5 -11.4 L 17.1 -10.4 L 14.5 -9.4 L 13.5 -6.8 L 12.5 -9.4 L 9.9 -10.4 L 12.5 -11.4 Z" fill="#ffd954" />
          </g>
        ) : mood === 'cry' ? (
          <g>
            {/* Squishy `> <` eyes + shimmering animated teardrops */}
            <path d="M -8.2 -4.6 L -3.6 -2.4 L -8.2 -0.2" fill="none" stroke={ink} strokeWidth="2.0" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M 8.2 -4.6 L 3.6 -2.4 L 8.2 -0.2" fill="none" stroke={ink} strokeWidth="2.0" strokeLinecap="round" strokeLinejoin="round" />
            <ellipse cx="-6.8" cy="2.6" rx="1.65" ry="2.6" fill="#54d8ff" className="kart-portrait-tear" />
            <ellipse cx="6.8" cy="2.6" rx="1.65" ry="2.6" fill="#54d8ff" className="kart-portrait-tear is-right" />
            <circle cx="-8.8" cy="6.6" r="1.25" fill="#9eeeff" className="kart-portrait-tear" />
            <circle cx="8.8" cy="6.6" r="1.25" fill="#9eeeff" className="kart-portrait-tear is-right" />
          </g>
        ) : mood === 'anxious' ? (
          <g>
            {/* Wide worried eyes + furrowed brows + bobbing blue sweat drop */}
            <circle cx="-5.6" cy="-2.2" r="2.8" fill={ink} />
            <circle cx="-4.6" cy="-3.2" r="1.05" fill="#ffffff" />
            <circle cx="5.6" cy="-2.2" r="2.8" fill={ink} />
            <circle cx="6.6" cy="-3.2" r="1.05" fill="#ffffff" />
            <path d="M -8.6 -6.2 Q -5.8 -8.2, -3.0 -6.4 M 3.0 -6.4 Q 5.8 -8.2, 8.6 -6.2" fill="none" stroke={ink} strokeWidth="1.35" strokeLinecap="round" />
            <path
              d="M 13.4 -11.5 C 15.8 -7.8, 15.6 -4.6, 13.4 -4.6 C 11.2 -4.6, 11.0 -7.8, 13.4 -11.5 Z"
              fill="#54d8ff"
              stroke={ink}
              strokeWidth="0.9"
              className="kart-portrait-sweat"
            />
          </g>
        ) : (
          /* Normal soulful bright jewel eyes */
          <g>
            <circle cx="-5.5" cy="-2.4" r="2.55" fill={ink} />
            <circle cx="-4.7" cy="-3.3" r="0.95" fill="#ffffff" />
            <circle cx="5.5" cy="-2.4" r="2.55" fill={ink} />
            <circle cx="6.3" cy="-3.3" r="0.95" fill="#ffffff" />
          </g>
        )}

        {/* Cute nose */}
        <ellipse cx="0" cy="0.8" rx={spec.species === 'dog' ? 2.1 : 1.5} ry="1.1" fill={spec.species === 'cat' || spec.species === 'bunny' ? '#ff7c9f' : ink} />

        {/* Expressive mouth */}
        {mood === 'happy' ? (
          <path d="M -3.6 3.2 Q 0 8.2, 3.6 3.2 Z" fill="#ff7392" stroke={ink} strokeWidth="1.1" strokeLinejoin="round" />
        ) : mood === 'anxious' ? (
          <ellipse cx="0" cy="5.0" rx="1.95" ry="2.25" fill="#ff7392" stroke={ink} strokeWidth="1.1" />
        ) : mood === 'cry' ? (
          <path d="M -3.4 6.2 Q 0 3.2, 3.4 6.2" fill="none" stroke={ink} strokeWidth="1.5" strokeLinecap="round" />
        ) : (
          <path d="M -3.0 3.8 Q 0 6.2, 3.0 3.8" fill="none" stroke={ink} strokeWidth="1.35" strokeLinecap="round" />
        )}
      </g>
    </svg>
  );
}

function KartFinishBanner({
  testId,
  label,
  place,
  character,
  driverName,
  finishMs,
  bestLapMs,
  totalKarts,
  eliminated = false,
  portalsCleared,
}: {
  testId: string;
  label: string | null;
  place: number;
  character: DriverCharacterId;
  driverName: string;
  finishMs: number;
  bestLapMs: number | null;
  totalKarts: number;
  eliminated?: boolean;
  portalsCleared?: number;
}) {
  const mood = eliminated ? 'cry' : getKartPortraitMood(place, totalKarts, true, true);
  const rankHeadline = eliminated
    ? `ELIMINATED · ${ordinalPlace(place).toUpperCase()}`
    : place === 1
      ? '1ST PLACE!'
      : `${ordinalPlace(place).toUpperCase()} PLACE`;
  const reasonLine = eliminated
    ? `${driverName} was lapped out${typeof portalsCleared === 'number' ? ` (${portalsCleared} portals)` : ''}`
    : place === 1
      ? `${driverName} ${typeof portalsCleared === 'number' ? `survived ${portalsCleared} portals!` : 'crossed the line 1st!'}`
      : `${driverName} finished ${ordinalPlace(place)}`;

  return (
    <div
      className={place === 1 ? 'kart-finish-banner is-winner' : 'kart-finish-banner'}
      role="status"
      aria-live="polite"
      data-testid={testId}
      data-place={place}
      data-eliminated={eliminated ? 'true' : 'false'}
    >
      <KartDriverPortrait character={character} mood={mood} size={52} />
      <div className="kart-finish-banner-copy">
        {label ? <span className="kart-finish-banner-kicker">{label}</span> : null}
        <strong className="kart-finish-banner-rank">{rankHeadline}</strong>
        <span className="kart-finish-banner-meta">
          {reasonLine} · {formatRaceClock(finishMs)}
          {bestLapMs !== null ? ` · Best ${formatRaceClock(bestLapMs)}` : ''}
        </span>
      </div>
    </div>
  );
}

interface HudTelemetry {
  character: DriverCharacterId;
  driverName: string;
  place: number;
  lap: number;
  stageIndex: number;
  stageCircuitId: CircuitId;
  stageReversed: boolean;
  eliminated: boolean;
  kmh: number;
  speedMps: number;
  recommendedSpeedMps: number;
  yawRate: number;
  driftCharge: number;
  boostTimer: number;
  boostKind: string;
  leftPct: number;
  rightPct: number;
  turnLeftOn: boolean;
  turnRightOn: boolean;
  brakeOn: boolean;
  bestLapMs: number | null;
  finishMs: number | null;
}

function arcSegmentPath(cx: number, cy: number, r: number, frac0: number, frac1: number): string {
  const a0 = Math.PI * (1 - frac0);
  const a1 = Math.PI * (1 - frac1);
  const x0 = cx + Math.cos(a0) * r;
  const y0 = cy - Math.sin(a0) * r;
  const x1 = cx + Math.cos(a1) * r;
  const y1 = cy - Math.sin(a1) * r;
  return `M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${r} ${r} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
}

const SPEEDO_BANDS: ReadonlyArray<{ readonly f0: number; readonly f1: number; readonly color: string }> = [
  { f0: 0, f1: 0.55, color: '#38e8ff' },
  { f0: 0.55, f1: 0.72, color: '#34d399' },
  { f0: 0.72, f1: 0.86, color: '#facc15' },
  { f0: 0.86, f1: 0.94, color: '#fb923c' },
  { f0: 0.94, f1: 1.0, color: '#ff5666' },
];

const F1Speedometer = memo(function F1Speedometer({
  speedMps,
  recommendedSpeedMps,
  kmh,
}: {
  speedMps: number;
  recommendedSpeedMps: number;
  kmh: number;
}) {
  const frac = Math.max(0, Math.min(1, speedMps / MAX_STRAIGHT_SPEED));
  const recFrac = Math.max(0, Math.min(1, recommendedSpeedMps / MAX_STRAIGHT_SPEED));
  const curColor = speedToColorHex(speedMps);
  const recColor = speedToColorHex(recommendedSpeedMps);

  const cx = 68;
  const cy = 64;
  const r = 50;
  const needleAng = Math.PI * (1 - frac);
  const nx = cx + Math.cos(needleAng) * (r - 8);
  const ny = cy - Math.sin(needleAng) * (r - 8);

  const recAng = Math.PI * (1 - recFrac);
  const tx = cx + Math.cos(recAng) * r;
  const ty = cy - Math.sin(recAng) * r;

  return (
    <div
      className="kart-speedometer"
      data-testid="kart-p1-speedometer"
      data-speed-color={curColor}
      data-target-kmh={Math.round(recommendedSpeedMps * 3.6)}
      aria-label={`Speed ${kmh} kilometers per hour, corner target ${Math.round(recommendedSpeedMps * 3.6)}`}
    >
      <svg viewBox="0 0 136 76" width="136" height="76" aria-hidden="true">
        {SPEEDO_BANDS.map((b) => (
          <path
            key={b.f0}
            d={arcSegmentPath(cx, cy, r, b.f0, b.f1)}
            fill="none"
            stroke={b.color}
            strokeWidth="8"
            strokeLinecap="butt"
            opacity="0.32"
          />
        ))}
        {frac > 0.01 ? (
          <path
            d={arcSegmentPath(cx, cy, r, 0, frac)}
            fill="none"
            stroke={curColor}
            strokeWidth="8"
            strokeLinecap="round"
          />
        ) : null}
        <circle cx={tx} cy={ty} r="5.5" fill={recColor} stroke="#0f172a" strokeWidth="2" />
        <line
          x1={cx}
          y1={cy}
          x2={nx}
          y2={ny}
          stroke={curColor}
          strokeWidth="3"
          strokeLinecap="round"
        />
        <circle cx={cx} cy={cy} r="5" fill={curColor} />
        <text
          x={cx}
          y={cy - 14}
          textAnchor="middle"
          fill={curColor}
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
          fontSize="18"
          fontWeight="800"
        >
          {kmh}
        </text>
        <text
          x={cx}
          y={cy - 2}
          textAnchor="middle"
          fill="#94a3b8"
          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
          fontSize="8.5"
          fontWeight="700"
          letterSpacing="0.08em"
        >
          KM/H
        </text>
      </svg>
    </div>
  );
});

const F1SteeringYoke = memo(function F1SteeringYoke({
  yawRate,
  speedMps,
  leftPct,
  rightPct,
  braking,
}: {
  yawRate: number;
  speedMps: number;
  leftPct: number;
  rightPct: number;
  braking: boolean;
}) {
  // Rotate F1 butterfly yoke smoothly up to ±52 deg proportional to live turn rate (`yawRate`)
  const turnNorm = Math.max(-1, Math.min(1, yawRate / 2.05));
  const deg = Math.round(turnNorm * 52 * 10) / 10;
  const speedColor = speedToColorHex(speedMps);
  const litLeds = Math.round(Math.max(0, Math.min(1, speedMps / MAX_STRAIGHT_SPEED)) * 5);

  return (
    <div
      className="kart-f1-yoke"
      data-testid="kart-p1-f1-yoke"
      data-turn-deg={deg}
      aria-label={`F1 steering yoke turn rate ${Math.round(deg)} degrees`}
    >
      <svg
        viewBox="0 0 120 74"
        width="116"
        height="72"
        style={{ transform: `rotate(${deg}deg)` }}
        className="kart-f1-yoke-svg"
        aria-hidden="true"
      >
        {/* Sculpted rectangular/butterfly F1 steering yoke silhouette (NOT a round wheel!) */}
        <path
          d="M 16 14 L 104 14 Q 114 14 114 26 L 112 52 Q 111 62 98 62 L 88 62 Q 84 62 82 54 L 78 48 L 42 48 L 38 54 Q 36 62 32 62 L 22 62 Q 9 62 8 52 L 6 26 Q 6 14 16 14 Z"
          fill="#182032"
        />
        {/* Sculpted cutout thumb holes */}
        <rect x="20" y="27" width="14" height="18" rx="5" fill="#0b1120" />
        <rect x="86" y="27" width="14" height="18" rx="5" fill="#0b1120" />
        {/* Ergonomic side grip wraps */}
        <rect x="7" y="22" width="10" height="32" rx="4" fill="#334155" />
        <rect x="103" y="22" width="10" height="32" rx="4" fill="#334155" />
        {/* Top F1 RPM / speed shift LEDs */}
        {[0, 1, 2, 3, 4].map((idx) => (
          <circle
            key={idx}
            cx={44 + idx * 8}
            cy={19}
            r="2.4"
            fill={idx < litLeds ? speedColor : '#334155'}
          />
        ))}
        {/* Center cockpit micro-display showing L / R rocket balance */}
        <rect x="41" y="25" width="38" height="17" rx="3.5" fill="#0b1120" />
        <rect
          x="45"
          y={28 + (1 - leftPct / 100) * 11}
          width="6"
          height={Math.max(1.5, (leftPct / 100) * 11)}
          rx="1.5"
          fill={braking ? '#ef4444' : '#fb923c'}
        />
        <rect
          x="69"
          y={28 + (1 - rightPct / 100) * 11}
          width="6"
          height={Math.max(1.5, (rightPct / 100) * 11)}
          rx="1.5"
          fill={braking ? '#ef4444' : '#fb923c'}
        />
        <line x1="60" y1="27" x2="60" y2="40" stroke="#475569" strokeWidth="1.5" />
      </svg>
    </div>
  );
});

interface MapArrowEntry {
  slot: number;
  circuitId: CircuitId;
  x: number;
  z: number;
  yaw: number;
  color: string;
  isFocus: boolean;
  bigLap: number;
}

const SHORT_CIRCUIT_NAMES: Readonly<Record<CircuitId, string>> = {
  'sunset-loop': 'Sunset',
  'canyon-crest': 'Canyon',
  'starlight-ring': 'Starlight',
  'cloud-gate': 'Cloud Gate',
};

function buildTrackSvgGeo(circuit: ReturnType<typeof getCircuit>, boxSize = 96, pad = 10) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const n of circuit.nodes) {
    if (n.x < minX) minX = n.x;
    if (n.x > maxX) maxX = n.x;
    if (n.z < minZ) minZ = n.z;
    if (n.z > maxZ) maxZ = n.z;
  }
  const span = Math.max(maxX - minX, maxZ - minZ, 1);
  const inner = boxSize - pad * 2;
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const half = boxSize * 0.5;
  const toSvg = (wx: number, wz: number) => ({
    sx: half + ((wx - cx) / span) * inner,
    sy: half - ((wz - cz) / span) * inner,
  });
  const pathD =
    circuit.nodes
      .map((n, idx) => {
        const p = toSvg(n.x, n.z);
        return `${idx === 0 ? 'M' : 'L'} ${p.sx.toFixed(1)} ${p.sy.toFixed(1)}`;
      })
      .join(' ') + ' Z';
  const n0 = circuit.nodes[0]!;
  return { pathD, startPt: toSvg(n0.x, n0.z), scalePoint: toSvg };
}

const CircuitMiniMap = memo(function CircuitMiniMap({
  circuitId,
  reversed,
  dots,
}: {
  circuitId: CircuitId;
  reversed: boolean;
  dots: ReadonlyArray<MapArrowEntry>;
}) {
  const circuit = getCircuit(circuitId, reversed);
  const { pathD, startPt, scalePoint } = useMemo(() => buildTrackSvgGeo(circuit, 96, 10), [circuit]);

  return (
    <svg
      className="kart-minimap"
      viewBox="0 0 96 96"
      aria-label={`${circuit.name} circuit map`}
      data-testid="kart-minimap"
    >
      <path d={pathD} fill="none" stroke="var(--stage-well)" strokeWidth="6.5" opacity="0.78" />
      <path d={pathD} fill="none" stroke="var(--on-accent)" strokeWidth="2.4" opacity="0.58" />
      <circle cx={startPt.sx} cy={startPt.sy} r="3.0" fill="var(--prism-4)" />
      {dots.map((dot) => {
        const pt = scalePoint(dot.x, dot.z);
        const deg = (dot.yaw * 180) / Math.PI;
        const sc = dot.isFocus ? 1.15 : 0.92;
        return (
          <g
            key={dot.slot}
            transform={`translate(${pt.sx.toFixed(1)}, ${pt.sy.toFixed(1)}) rotate(${deg.toFixed(1)}) scale(${sc})`}
            data-testid={`kart-map-arrow-${dot.slot}`}
          >
            {dot.isFocus ? (
              <circle cx="0" cy="0" r="6.8" fill="none" stroke="var(--on-accent)" strokeWidth="1.2" opacity="0.7" />
            ) : null}
            <polygon
              points="0,-5.8 4.4,4.8 0,2.2 -4.4,4.8"
              fill={dot.color}
              stroke="var(--stage-well)"
              strokeWidth="1.2"
              strokeLinejoin="round"
            />
          </g>
        );
      })}
    </svg>
  );
});

const QuadCircuitOverviewMap = memo(function QuadCircuitOverviewMap({
  activeCircuitId,
  arrows,
}: {
  activeCircuitId: CircuitId;
  arrows: ReadonlyArray<MapArrowEntry>;
}) {
  const tiles = useMemo(
    () =>
      CIRCUIT_LIST.map((c) => ({
        id: c.id,
        label: SHORT_CIRCUIT_NAMES[c.id],
        geo: buildTrackSvgGeo(c, 76, 9),
      })),
    [],
  );

  return (
    <div
      className="kart-quad-map"
      role="img"
      aria-label="All 4 circuits live radar"
      data-testid="kart-quad-map"
    >
      {tiles.map((tile) => {
        const onTile = arrows.filter((a) => a.circuitId === tile.id);
        const isActive = tile.id === activeCircuitId;
        return (
          <div
            key={tile.id}
            className={isActive ? 'kart-quad-tile is-active' : 'kart-quad-tile'}
            data-testid={`kart-quad-tile-${tile.id}`}
            data-active={isActive ? 'true' : 'false'}
          >
            <span className="kart-quad-label">{tile.label}</span>
            <svg viewBox="0 0 76 76" className="kart-quad-svg" aria-hidden="true">
              <path
                d={tile.geo.pathD}
                fill="none"
                stroke="var(--stage-well)"
                strokeWidth="5.4"
                opacity="0.72"
              />
              <path
                d={tile.geo.pathD}
                fill="none"
                stroke={isActive ? 'var(--accent)' : 'var(--on-accent)'}
                strokeWidth="2.1"
                opacity={isActive ? 0.92 : 0.45}
              />
              <circle cx={tile.geo.startPt.sx} cy={tile.geo.startPt.sy} r="2.5" fill="var(--prism-4)" />
              {onTile.map((dot) => {
                const pt = tile.geo.scalePoint(dot.x, dot.z);
                const deg = (dot.yaw * 180) / Math.PI;
                const sc = dot.isFocus ? 1.08 : 0.88;
                return (
                  <g
                    key={dot.slot}
                    transform={`translate(${pt.sx.toFixed(1)}, ${pt.sy.toFixed(1)}) rotate(${deg.toFixed(1)}) scale(${sc})`}
                    data-testid={`kart-quad-arrow-${dot.slot}`}
                  >
                    {dot.isFocus ? (
                      <circle cx="0" cy="0" r="6.4" fill="none" stroke="var(--on-accent)" strokeWidth="1.2" opacity="0.78" />
                    ) : null}
                    <polygon
                      points="0,-5.4 4.1,4.5 0,2.0 -4.1,4.5"
                      fill={dot.color}
                      stroke="var(--stage-well)"
                      strokeWidth="1.2"
                      strokeLinejoin="round"
                    />
                  </g>
                );
              })}
            </svg>
          </div>
        );
      })}
    </div>
  );
});

function detectInitialRendererBackend(): 'webgl2' | 'canvas2d' {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 'canvas2d';
  const param = new URLSearchParams(window.location.search).get('renderer');
  if (param === '2d' || param === 'canvas2d') return 'canvas2d';
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2');
    return gl ? 'webgl2' : 'canvas2d';
  } catch {
    return 'canvas2d';
  }
}

export interface MicroKartViewProps {
  onExit: () => void;
}

export function MicroKartView({ onExit }: MicroKartViewProps) {
  const [rendererBackend, setRendererBackend] = useState<'webgl2' | 'canvas2d'>(() =>
    detectInitialRendererBackend(),
  );
  const [circuitId, setCircuitId] = useState<CircuitId>('sunset-loop');
  const [reversed, setReversed] = useState<boolean>(false);
  const [raceFormat, setRaceFormat] = useState<KartRaceFormat>('grand-prix');
  const [p1Character, setP1Character] = useState<DriverCharacterId>('fox');
  const [localMode, setLocalMode] = useState<'1p' | '2p-local'>('1p');
  const [hasStarted, setHasStarted] = useState<boolean>(false);
  const [menuDirty, setMenuDirty] = useState<boolean>(false);
  const [netplay, setNetplay] = useState<NetplayState>(() => getSharedNetplay().getState());
  const [inviteSecondsLeft, setInviteSecondsLeft] = useState(20);
  const [paused, setPaused] = useState<boolean>(() => getSharedGamePaused());
  const [overlayOpen, setOverlayOpen] = useState<boolean>(() => getSharedOverlayOpen());
  const [musicOn, setMusicOn] = useState<boolean>(() => getSharedMusicOn());
  const [sfxOn, setSfxOn] = useState<boolean>(() => getSharedSfxOn());
  const [countdown, setCountdown] = useState<number>(2);
  const [countdownKey, setCountdownKey] = useState<number>(0);
  const [countdownLang, setCountdownLang] = useState<CountdownLanguage>(() =>
    pickCountdownLanguage(),
  );
  const [wins, setWins] = useState<[number, number]>([0, 0]);
  const [raceStatus, setRaceStatus] = useState<'racing' | 'finished'>('racing');
  const [winnerSlot, setWinnerSlot] = useState<number | null>(null);
  const [elapsedHudMs, setElapsedHudMs] = useState(0);
  const [nextTrackPopoverDelaySec, setNextTrackPopoverDelaySec] = useState<number>(5);
  const [isDesktopKeyboard, setIsDesktopKeyboard] = useState<boolean>(detectDesktopKeyboard);
  const [standings, setStandings] = useState<StandingEntry[]>([]);
  const [marathonLeadGap, setMarathonLeadGap] = useState<number>(0);
  const [marathonHunt, setMarathonHunt] = useState<MarathonHuntState | null>(null);
  const [survivorsCount, setSurvivorsCount] = useState<number>(8);
  const [portalFlashKey, setPortalFlashKey] = useState<number>(0);
  const [koToast, setKoToast] = useState<string | null>(null);
  const [p1Hud, setP1Hud] = useState<HudTelemetry>({
    character: 'fox',
    driverName: 'Ren',
    place: 1,
    lap: 1,
    stageIndex: 0,
    stageCircuitId: 'sunset-loop',
    stageReversed: false,
    eliminated: false,
    kmh: 0,
    speedMps: 0,
    recommendedSpeedMps: MAX_STRAIGHT_SPEED,
    yawRate: 0,
    driftCharge: 0,
    boostTimer: 0,
    boostKind: 'none',
    leftPct: 100,
    rightPct: 100,
    turnLeftOn: false,
    turnRightOn: false,
    brakeOn: false,
    bestLapMs: null,
    finishMs: null,
  });
  const [p2Hud, setP2Hud] = useState<HudTelemetry>({
    character: 'cat',
    driverName: 'Mochi',
    place: 2,
    lap: 1,
    stageIndex: 0,
    stageCircuitId: 'sunset-loop',
    stageReversed: false,
    eliminated: false,
    kmh: 0,
    speedMps: 0,
    recommendedSpeedMps: MAX_STRAIGHT_SPEED,
    yawRate: 0,
    driftCharge: 0,
    boostTimer: 0,
    boostKind: 'none',
    leftPct: 100,
    rightPct: 100,
    turnLeftOn: false,
    turnRightOn: false,
    brakeOn: false,
    bestLapMs: null,
    finishMs: null,
  });
  const [analogSteerUi, setAnalogSteerUi] = useState<number>(0);
  const [mapDots, setMapDots] = useState<MapArrowEntry[]>([]);
  const distantDomP1Ref = useRef<Map<DriverCharacterId, DistantMarkerDom>>(new Map());
  const distantDomP2Ref = useRef<Map<DriverCharacterId, DistantMarkerDom>>(new Map());
  const viewportCssSizeRef = useRef<{ w: number; h: number }>({ w: 960, h: 540 });

  const activeKartRoom =
    netplay.activeRoom && netplay.activeRoom.gameId === 'micro-kart'
      ? netplay.activeRoom
      : null;
  const online8pRoom = netplay.kartRoom;
  const isInOnline8P = Boolean(online8pRoom && online8pRoom.myRole !== 'none');
  const isOnline8PWaiting = Boolean(online8pRoom && online8pRoom.status === 'waiting' && isInOnline8P);
  const isOnline8PPlaying = Boolean(online8pRoom && online8pRoom.status === 'playing' && isInOnline8P);
  const isOnline8PSpectator = Boolean(online8pRoom && online8pRoom.myRole === 'spectator');
  const myOnline8PSlot = online8pRoom?.myRole === 'player' ? online8pRoom.mySlot : null;

  const isOnline2P = activeKartRoom !== null;
  const isReadyCheck = activeKartRoom?.status === 'ready_check';
  const isNetworkPaused = activeKartRoom?.syncStatus === 'paused';
  const isInviting = netplay.myPendingInvite?.gameId === 'micro-kart';
  const effectiveMode: KartRaceMode = isInOnline8P
    ? 'online-8p'
    : isOnline2P
      ? '2p-online'
      : localMode;
  const isSplit2P = effectiveMode === '2p-local';

  const [spectateSlot, setSpectateSlot] = useState<number>(0);
  const [lobbySecondsLeft, setLobbySecondsLeft] = useState<number>(120);
  const [lobbyNotice, setLobbyNotice] = useState<string | null>(null);
  const [touchBrakingUi, setTouchBrakingUi] = useState<boolean>(false);
  const touchBrakeRef = useRef<boolean>(false);
  const online8pStartedIdRef = useRef<string | null>(null);
  const online8pHasSnappedRef = useRef<boolean>(false);
  const lastClosedNoticeAtRef = useRef<number>(0);
  const lastSentInputKeyRef = useRef<string>('');
  const lastSentInputAtRef = useRef<number>(0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const webglRendererRef = useRef<MicroKartWebGL2Renderer | null>(null);
  const pauseMenuRef = useRef<HTMLDivElement | null>(null);
  const raceRef = useRef<KartRaceState>(createRaceState('sunset-loop', '1p', 1));
  const cam1Ref = useRef<ChaseCamera>(createChaseCamera());
  const cam2Ref = useRef<ChaseCamera>(createChaseCamera());
  const synthRef = useRef<MicroKartSynth | null>(null);
  const pressedKeysRef = useRef<Set<string>>(new Set());
  const activePointersRef = useRef<
    Map<number, { player: 0 | 1; zone: 'left' | 'right' | 'brake' }>
  >(new Map());
  const analogSteerRef = useRef<number | null>(null);
  const analogPointerIdRef = useRef<number | null>(null);
  const countdownRef = useRef(countdown);
  countdownRef.current = countdown;
  const activeRoomIdRef = useRef<string | null>(null);
  const activeRoomStartedRef = useRef<string | null>(null);
  const finishAwardedRef = useRef(false);

  const syncHudFromRace = useCallback((race: KartRaceState, focusLocalSlot = 0) => {
    const k0 = race.karts[focusLocalSlot] ?? race.karts[0]!;
    const k1 = race.karts[1];
    const c0 = getCircuitForKart(race, k0);
    setElapsedHudMs(Math.round(race.elapsedMs));
    setRaceStatus(race.status);
    setWinnerSlot(race.winnerSlot);
    setMarathonLeadGap(race.marathonLeadGapLaps);
    setMarathonHunt(race.marathonHunt);
    setSurvivorsCount(race.survivorsCount);
    setP1Hud({
      character: k0.character,
      driverName: getKartDriverSpec(k0.character).driverName,
      place: k0.place,
      lap: race.format === 'marathon' ? k0.stageIndex + 1 : Math.min(TOTAL_LAPS, k0.lap),
      stageIndex: k0.stageIndex,
      stageCircuitId: c0.id,
      stageReversed: c0.reversed,
      eliminated: k0.eliminated,
      kmh: Math.round(k0.speed * 3.6),
      speedMps: k0.speed,
      recommendedSpeedMps: getRecommendedSpeedAtS(c0, k0.s),
      yawRate: k0.yawRate,
      driftCharge: k0.driftCharge,
      boostTimer: k0.boostTimer,
      boostKind: k0.boostKind,
      leftPct: Math.round(k0.leftThrottle * 100),
      rightPct: Math.round(k0.rightThrottle * 100),
      turnLeftOn: k0.driftDir === -1 || k0.leftThrottle < k0.rightThrottle - 0.08,
      turnRightOn: k0.driftDir === 1 || k0.rightThrottle < k0.leftThrottle - 0.08,
      brakeOn: k0.braking,
      bestLapMs: k0.bestLapMs,
      finishMs: k0.finishMs,
    });
    if (k1) {
      const c1 = getCircuitForKart(race, k1);
      setP2Hud({
        character: k1.character,
        driverName: getKartDriverSpec(k1.character).driverName,
        place: k1.place,
        lap: race.format === 'marathon' ? k1.stageIndex + 1 : Math.min(TOTAL_LAPS, k1.lap),
        stageIndex: k1.stageIndex,
        stageCircuitId: c1.id,
        stageReversed: c1.reversed,
        eliminated: k1.eliminated,
        kmh: Math.round(k1.speed * 3.6),
        speedMps: k1.speed,
        recommendedSpeedMps: getRecommendedSpeedAtS(c1, k1.s),
        yawRate: k1.yawRate,
        driftCharge: k1.driftCharge,
        boostTimer: k1.boostTimer,
        boostKind: k1.boostKind,
        leftPct: Math.round(k1.leftThrottle * 100),
        rightPct: Math.round(k1.rightThrottle * 100),
        turnLeftOn: k1.driftDir === -1 || k1.leftThrottle < k1.rightThrottle - 0.08,
        turnRightOn: k1.driftDir === 1 || k1.rightThrottle < k1.leftThrottle - 0.08,
        brakeOn: k1.braking,
        bestLapMs: k1.bestLapMs,
        finishMs: k1.finishMs,
      });
    }
    const activeCount =
      race.format === 'marathon' ? Math.max(1, race.survivorsCount) : race.karts.length;
    const isFinished = race.status === 'finished';
    const nextStandings: StandingEntry[] = [...race.karts]
      .sort((a, b) => a.place - b.place)
      .map((k) => {
        const spec = getKartDriverSpec(k.character);
        const myRoleNow = getSharedNetplay().getState().kartRoom?.myRole;
        const isSpecNow = race.mode === 'online-8p' && myRoleNow === 'spectator';
        const humanTag =
          race.mode === '2p-local'
            ? k.slot === 0
              ? 'P1'
              : k.slot === 1
                ? 'P2'
                : null
            : race.mode === 'online-8p'
              ? isSpecNow
                ? k.slot === focusLocalSlot
                  ? 'CAM'
                  : k.isHuman
                    ? 'LIVE'
                    : null
                : k.slot === focusLocalSlot
                  ? 'YOU'
                  : k.isHuman
                    ? 'LIVE'
                    : null
              : k.slot === focusLocalSlot
                ? 'YOU'
                : k.isRemote
                  ? 'P2'
                  : null;
        const mood: KartPortraitMood = k.eliminated
          ? 'cry'
          : getKartPortraitMood(k.place, activeCount, isFinished, k.finishMs !== null);
        const kc = getCircuitForKart(race, k);
        const lapNumber =
          race.format === 'marathon'
            ? Math.floor(k.stageIndex / MARATHON_CYCLE_STAGES) + 1
            : Math.min(TOTAL_LAPS, k.lap);
        let verticalProgress = 0;
        let trackFrac = 0;
        if (race.format === 'marathon') {
          const clampedProg = Math.max(0, k.marathonProgress);
          trackFrac = Math.max(0, Math.min(0.999, clampedProg - Math.floor(clampedProg)));
          verticalProgress = (clampedProg % MARATHON_CYCLE_STAGES) / MARATHON_CYCLE_STAGES;
        } else {
          const clampedUnwrapped = Math.max(0, k.unwrappedS);
          trackFrac = (clampedUnwrapped % kc.totalLength) / kc.totalLength;
          verticalProgress = trackFrac;
        }
        return {
          slot: k.slot,
          place: k.place,
          character: k.character,
          driverName: spec.driverName,
          isHuman: k.isHuman,
          humanTag,
          finished: k.finishMs !== null,
          eliminated: k.eliminated,
          stageIndex: k.stageIndex,
          circuitId: kc.id,
          reversed: kc.reversed,
          lapNumber,
          trackPercent: Math.min(99, Math.floor(trackFrac * 100)),
          mapColor: spec.mapGlow,
          verticalProgress,
          mood,
        };
      });
    setStandings(nextStandings);
    setMapDots(
      race.karts
        .filter((k) => !k.eliminated)
        .map((k) => ({
          slot: k.slot,
          circuitId: getCircuitForKart(race, k).id,
          x: k.x,
          z: k.z,
          yaw: k.yaw,
          color: getKartDriverSpec(k.character).mapGlow,
          isFocus: k.slot === focusLocalSlot,
          bigLap: Math.floor(k.stageIndex / MARATHON_CYCLE_STAGES) + 1,
        })),
    );
  }, []);

  const triggerFreshCountdown = useCallback(
    (lang: CountdownLanguage = pickCountdownLanguage()) => {
      countdownRef.current = 2;
      setCountdownLang(lang);
      setCountdown(2);
      setCountdownKey((k) => k + 1);
    },
    [],
  );

  const resetRace = useCallback(
    (
      nextCircuit: CircuitId,
      nextMode: KartRaceMode,
      seed = Math.floor(Math.random() * 1_000_000) + 1,
      names?: { p1?: string; p2?: string },
      lang?: CountdownLanguage,
      overrideP1Char?: DriverCharacterId,
      overrideReversed?: boolean,
      overrideFormat?: KartRaceFormat,
      stayPaused = false,
    ) => {
      const chosenChar = overrideP1Char ?? p1Character;
      const nextReversed = overrideReversed ?? reversed;
      const nextFormat = overrideFormat ?? raceFormat;
      const fresh = createRaceState(nextCircuit, nextMode, seed, {
        ...names,
        p1Character: chosenChar,
        reversed: nextReversed,
        format: nextFormat,
      });
      // In 2P Online, mark our assigned slot as local human and opponent slot as remote!
      if (nextMode === '2p-online' && activeKartRoom) {
        const mySlot = activeKartRoom.mySlot;
        const oppSlot = mySlot === 0 ? 1 : 0;
        const myKart = fresh.karts[mySlot]!;
        const oppKart = fresh.karts[oppSlot]!;
        (myKart as { isHuman: boolean; isRemote: boolean }).isHuman = true;
        (myKart as { isHuman: boolean; isRemote: boolean }).isRemote = false;
        (oppKart as { isHuman: boolean; isRemote: boolean }).isHuman = false;
        (oppKart as { isHuman: boolean; isRemote: boolean }).isRemote = true;
      }
      raceRef.current = fresh;
      cam1Ref.current = createChaseCamera();
      cam2Ref.current = createChaseCamera();
      const focusSlot = nextMode === '2p-online' && activeKartRoom ? activeKartRoom.mySlot : 0;
      updateChaseCamera(cam1Ref.current, fresh.karts[focusSlot]!, 1);
      if (fresh.karts[1]) {
        updateChaseCamera(cam2Ref.current, fresh.karts[1], 1);
      }
      finishAwardedRef.current = false;
      pressedKeysRef.current.clear();
      activePointersRef.current.clear();
      setKoToast(null);
      syncHudFromRace(fresh, focusSlot);
      setNextTrackPopoverDelaySec(5);
      const audio = getSharedArcadeAudio();
      audio.cutToPlaylist(getMicroKartPlaylistForCircuit(nextCircuit, nextReversed), 0.35);
      if (nextFormat === 'marathon') {
        const upcoming = getMarathonStageForKart(fresh, fresh.karts[focusSlot]!, 1);
        audio.preloadTrack(getMicroKartPlaylistForCircuit(upcoming.circuitId, upcoming.reversed)[0]);
      }
      if (stayPaused) {
        setMenuDirty(true);
      } else {
        setHasStarted(true);
        setMenuDirty(false);
        setSharedGamePaused(false);
        triggerFreshCountdown(lang);
      }
    },
    [activeKartRoom, p1Character, raceFormat, reversed, syncHudFromRace, triggerFreshCountdown],
  );

  // Restrict 2P Split-Screen (`2p-local`) strictly to desktop environments with keyboards (#406)
  useEffect(() => {
    const syncDesktop = () => {
      const desktop = detectDesktopKeyboard();
      setIsDesktopKeyboard(desktop);
    };
    window.addEventListener('resize', syncDesktop);
    const mq =
      typeof window.matchMedia === 'function' ? window.matchMedia('(pointer: coarse)') : null;
    mq?.addEventListener?.('change', syncDesktop);
    return () => {
      window.removeEventListener('resize', syncDesktop);
      mq?.removeEventListener?.('change', syncDesktop);
    };
  }, []);

  useEffect(() => {
    if (!isDesktopKeyboard && localMode === '2p-local' && !isOnline2P) {
      setLocalMode('1p');
      resetRace(circuitId, '1p');
    }
  }, [circuitId, isDesktopKeyboard, isOnline2P, localMode, resetRace]);

  const nextStage = getNextRaceStage(circuitId, reversed);
  const nextStageTitle = formatCircuitTitle(nextStage.circuitId, nextStage.reversed);

  const advanceToNextTrack = useCallback(() => {
    const stage = getNextRaceStage(circuitId, reversed);
    setCircuitId(stage.circuitId);
    setReversed(stage.reversed);
    if (isOnline2P && activeKartRoom) {
      resetRace(
        stage.circuitId,
        '2p-online',
        activeKartRoom.seed + 1,
        undefined,
        undefined,
        undefined,
        stage.reversed,
      );
    } else {
      resetRace(stage.circuitId, localMode, undefined, undefined, undefined, undefined, stage.reversed);
    }
  }, [activeKartRoom, circuitId, isOnline2P, localMode, resetRace, reversed]);

  // Auto-dismiss Knockout elimination toast after 3.2s (#412)
  useEffect(() => {
    if (!koToast) return;
    const timer = window.setTimeout(() => setKoToast(null), 3200);
    return () => window.clearTimeout(timer);
  }, [koToast]);

  // Wait 5 seconds AFTER all human players finish before surfacing the separate Continue to Next Track popover (#406)
  useEffect(() => {
    if (raceStatus !== 'finished') {
      setNextTrackPopoverDelaySec(5);
      return;
    }
    if (paused || nextTrackPopoverDelaySec <= 0) return;
    const timer = window.setTimeout(() => {
      setNextTrackPopoverDelaySec((s) => Math.max(0, s - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [nextTrackPopoverDelaySec, paused, raceStatus]);

  // Audio & shared pause subscriptions
  useEffect(() => {
    const audio = getSharedArcadeAudio();
    const initial = raceRef.current;
    audio.setPlaylist(getMicroKartPlaylistForCircuit(initial.circuitId, initial.reversed));
    const synth = new MicroKartSynth();
    synthRef.current = synth;
    const unsubAudio = subscribeSharedAudio((mOn, _now, sOn) => {
      setMusicOn(mOn);
      setSfxOn(sOn);
    });
    const unsubPause = subscribeSharedGamePause(setPaused);
    const unsubOverlay = subscribeSharedOverlayOpen(setOverlayOpen);

    // Initialize camera & HUD on mount
    updateChaseCamera(cam1Ref.current, raceRef.current.karts[0]!, 1);
    syncHudFromRace(raceRef.current, 0);

    return () => {
      unsubAudio();
      unsubPause();
      unsubOverlay();
      synth.dispose();
      synthRef.current = null;
    };
  }, [syncHudFromRace]);

  // Keep background music synchronized with Music toggle and Pause state (#392)
  useEffect(() => {
    getSharedArcadeAudio().setActive(musicOn && !paused);
  }, [musicOn, paused]);

  // Netplay presence & room lifecycle
  useEffect(() => {
    const client = getSharedNetplay();
    client.setCurrentApp('micro-kart');
    const unsubState = client.subscribe((nextState) => {
      setNetplay(nextState);
      const room =
        nextState.activeRoom && nextState.activeRoom.gameId === 'micro-kart'
          ? nextState.activeRoom
          : null;
      if (room && activeRoomIdRef.current !== room.id) {
        activeRoomIdRef.current = room.id;
        if (room.status === 'playing') {
          activeRoomStartedRef.current = room.id;
          const p0Name = room.players[0]?.name ?? 'P1';
          const p1Name = room.players[1]?.name ?? 'P2';
          resetRace(
            circuitId,
            '2p-online',
            room.seed,
            { p1: p0Name, p2: p1Name },
            pickCountdownLanguage(mulberry32((room.seed ^ 0x5a5a5a5a) >>> 0)),
          );
          setWins([0, 0]);
        }
      } else if (
        room &&
        room.status === 'playing' &&
        activeRoomStartedRef.current !== room.id
      ) {
        activeRoomStartedRef.current = room.id;
        const p0Name = room.players[0]?.name ?? 'P1';
        const p1Name = room.players[1]?.name ?? 'P2';
        resetRace(
          circuitId,
          '2p-online',
          room.seed,
          { p1: p0Name, p2: p1Name },
          pickCountdownLanguage(mulberry32((room.seed ^ 0x5a5a5a5a) >>> 0)),
        );
      } else if (!room && activeRoomIdRef.current !== null) {
        activeRoomIdRef.current = null;
        activeRoomStartedRef.current = null;
        resetRace(circuitId, localMode, 1);
      }
    });

    const unsubEvents = client.onRoomEvent((event) => {
      if (event.kind === 'match_start') {
        const payload = event.payload as { gameId?: string; seed?: number; id?: string; roomId?: string } | null;
        if (payload && payload.gameId === 'micro-kart') {
          const rid = payload.id ?? payload.roomId ?? null;
          if (rid && activeRoomStartedRef.current !== rid) {
            activeRoomIdRef.current = rid;
            activeRoomStartedRef.current = rid;
            resetRace(
              circuitId,
              '2p-online',
              payload.seed ?? 1337,
              undefined,
              pickCountdownLanguage(mulberry32(((payload.seed ?? 1337) ^ 0x5a5a5a5a) >>> 0)),
            );
          }
        }
        return;
      }
      if (event.kind === 'sync_resumed') {
        triggerFreshCountdown();
        return;
      }
      if (event.kind === 'sync_timeout') {
        void getSharedNetplay().leaveRoom();
        onExit();
        return;
      }
      if (event.senderId === client.getState().clientId) return;
      if (event.kind === 'kart_state') {
        const payload = event.payload as { slot?: number; snap?: KartNetSnapshot } | null;
        if (payload && payload.snap && typeof payload.slot === 'number') {
          const target = raceRef.current.karts[payload.slot];
          if (target && target.isRemote) {
            applyRemoteKartSnapshot(target, payload.snap);
            if (payload.snap.finishMs !== null && raceRef.current.status === 'racing') {
              raceRef.current.status = 'finished';
              raceRef.current.winnerSlot = payload.slot;
              syncHudFromRace(raceRef.current, activeKartRoom?.mySlot ?? 0);
            }
          }
        }
      }
    });

    return () => {
      unsubState();
      unsubEvents();
    };
  }, [activeKartRoom?.mySlot, circuitId, localMode, onExit, resetRace, syncHudFromRace, triggerFreshCountdown]);

  // Invite countdown timer
  useEffect(() => {
    const invite = netplay.myPendingInvite;
    if (!invite || invite.gameId !== 'micro-kart') {
      setInviteSecondsLeft(20);
      return;
    }
    const tickInvite = () => {
      const remaining = Math.max(
        0,
        Math.ceil((INVITE_TIMEOUT_MS - (Date.now() - invite.createdAt)) / 1000),
      );
      setInviteSecondsLeft(remaining);
      if (remaining <= 0) {
        void getSharedNetplay().cancelInvite();
      }
    };
    tickInvite();
    const id = window.setInterval(tickInvite, 250);
    return () => window.clearInterval(id);
  }, [netplay.myPendingInvite]);

  // 22-language neural TTS "Ready… / Go!" countdown
  useEffect(() => {
    if (countdown <= 0 || paused || isReadyCheck || isInviting || isNetworkPaused) return;
    const phase = countdown >= 2 ? 'ready' : 'go';
    getSharedArcadeAudio().playCountdownPhrase(countdownLang, phase);
    const beatMs = phase === 'ready' ? COUNTDOWN_READY_MS : COUNTDOWN_GO_MS;
    const id = window.setTimeout(() => {
      setCountdown((c) => Math.max(0, c - 1));
    }, beatMs);
    return () => window.clearTimeout(id);
  }, [countdown, countdownKey, countdownLang, paused, isReadyCheck, isInviting, isNetworkPaused]);

  // Live 25Hz netplay kart state broadcast in Online 2P
  useEffect(() => {
    if (!isOnline2P || !activeKartRoom || isReadyCheck || isNetworkPaused || countdown > 0) return;
    const mySlot = activeKartRoom.mySlot;
    const pushState = () => {
      const myKart = raceRef.current.karts[mySlot];
      if (!myKart) return;
      void getSharedNetplay().sendRoomEvent('kart_state', {
        slot: mySlot,
        snap: toKartNetSnapshot(myKart),
      });
    };
    const id = window.setInterval(pushState, 45);
    return () => window.clearInterval(id);
  }, [activeKartRoom, countdown, isNetworkPaused, isOnline2P, isReadyCheck]);

  // 8-Player Online Micro Kart: waiting timer, closed-lobby notice, race bootstrap & 20Hz authoritative snapshot sync (#438)
  useEffect(() => {
    if (!online8pRoom || online8pRoom.status !== 'waiting') return;
    const tick = () => {
      setLobbySecondsLeft(Math.max(0, Math.ceil((online8pRoom.timeoutAt - Date.now()) / 1000)));
    };
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [online8pRoom]);

  useEffect(() => {
    const notice = netplay.kartClosedNotice;
    if (!notice || notice.at === lastClosedNoticeAtRef.current) return;
    if (notice.hostId !== netplay.clientId) return;
    lastClosedNoticeAtRef.current = notice.at;
    if (notice.reason === 'all_dismissed') {
      setLobbyNotice('All online players dismissed the race invite.');
      setSharedGamePaused(true);
    } else if (notice.reason === 'timeout') {
      setLobbyNotice('Waiting lobby timed out after 2 minutes.');
      setSharedGamePaused(true);
    }
  }, [netplay.kartClosedNotice, netplay.clientId]);

  // Keep local p1Character synchronized with server-assigned character while in an 8P room (#444)
  useEffect(() => {
    if (!online8pRoom || online8pRoom.myRole !== 'player') return;
    const me = online8pRoom.players.find((p) => p.id === netplay.clientId);
    if (me && me.character !== p1Character) {
      setP1Character(me.character);
    }
  }, [netplay.clientId, online8pRoom, p1Character]);

  useEffect(() => {
    if (!isOnline8PPlaying || !online8pRoom) {
      if (!isInOnline8P && online8pStartedIdRef.current !== null) {
        online8pStartedIdRef.current = null;
        online8pHasSnappedRef.current = false;
        // Cleanly exit online-8p so no orphaned isHuman slot can ever sit idle on the track (#444)
        const cleanLocal = createRaceState(circuitId, localMode, 1, {
          p1Character,
          reversed,
          format: raceFormat,
        });
        raceRef.current = cleanLocal;
        cam1Ref.current = createChaseCamera();
        updateChaseCamera(cam1Ref.current, cleanLocal.karts[0]!, 1);
        syncHudFromRace(cleanLocal, 0);
        setHasStarted(false);
        setMenuDirty(false);
        setSharedGamePaused(true);
      }
      return;
    }
    if (online8pStartedIdRef.current !== online8pRoom.id) {
      online8pStartedIdRef.current = online8pRoom.id;
      online8pHasSnappedRef.current = false;
      setCircuitId(online8pRoom.circuitId);
      setReversed(online8pRoom.reversed);
      setRaceFormat(online8pRoom.format);
      const fresh = createRaceState(online8pRoom.circuitId, 'online-8p', online8pRoom.seed, {
        reversed: online8pRoom.reversed,
        format: online8pRoom.format,
        humanRoster: online8pRoom.players.map((p) => ({
          slot: p.slot,
          name: p.name,
          character: p.character,
        })),
      });
      raceRef.current = fresh;
      cam1Ref.current = createChaseCamera();
      const initFocus = myOnline8PSlot ?? 0;
      setSpectateSlot(initFocus);
      updateChaseCamera(cam1Ref.current, fresh.karts[initFocus] ?? fresh.karts[0]!, 1);
      finishAwardedRef.current = false;
      setHasStarted(true);
      setMenuDirty(false);
      setSharedGamePaused(false);
      setKoToast(null);
      if (online8pRoom.countdownRemainingMs > 300) {
        triggerFreshCountdown();
      } else {
        countdownRef.current = 0;
        setCountdown(0);
      }
      getSharedArcadeAudio().cutToPlaylist(
        getMicroKartPlaylistForCircuit(online8pRoom.circuitId, online8pRoom.reversed),
        0.35,
      );
      syncHudFromRace(fresh, initFocus);
    } else if (myOnline8PSlot !== null) {
      // Immediately align camera & HUD when transitioning spectator -> live driver takeover (#444)
      const fk = raceRef.current.karts[myOnline8PSlot];
      if (fk) {
        syncHudFromRace(raceRef.current, myOnline8PSlot);
      }
    }

    const unsub = getSharedNetplay().subscribeKartState((snap: AuthoritativeRaceSnapshot) => {
      const race = raceRef.current;
      if (race.mode !== 'online-8p') return;
      const firstSnap = !online8pHasSnappedRef.current;
      online8pHasSnappedRef.current = true;
      const { localPortalCrossed } = applyAuthoritativeRaceSnapshot(
        race,
        snap,
        myOnline8PSlot,
        firstSnap,
      );
      if (localPortalCrossed && myOnline8PSlot !== null) {
        setPortalFlashKey((k) => k + 1);
        const fk = race.karts[myOnline8PSlot];
        if (fk) {
          const st = getMarathonStageForKart(race, fk, fk.stageIndex);
          getSharedArcadeAudio().cutToPlaylist(
            getMicroKartPlaylistForCircuit(st.circuitId, st.reversed),
            0.2,
          );
        }
      }
      const focusIdx = myOnline8PSlot ?? spectateSlot;
      if (firstSnap) {
        const fk = race.karts[focusIdx] ?? race.karts[0]!;
        updateChaseCamera(cam1Ref.current, fk, 1);
      }
    });
    return unsub;
  }, [
    isInOnline8P,
    isOnline8PPlaying,
    myOnline8PSlot,
    online8pRoom,
    spectateSlot,
    syncHudFromRace,
    triggerFreshCountdown,
  ]);

  // Keyboard listeners + deterministic E2E test hook (`yolo:kart:step`)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (overlayOpen || isEditableElement(e.target)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        toggleSharedGamePaused();
        return;
      }
      if (paused) return;
      if (raceRef.current.status === 'finished' && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault();
        if (isOnline2P && activeKartRoom) {
          resetRace(circuitId, '2p-online', activeKartRoom.seed + 1);
        } else {
          resetRace(circuitId, localMode);
        }
        return;
      }
      const code = e.code || e.key;
      if (
        code === 'KeyA' ||
        code === 'KeyD' ||
        code === 'KeyS' ||
        code === 'ArrowLeft' ||
        code === 'ArrowRight' ||
        code === 'ArrowDown' ||
        e.key === 'a' ||
        e.key === 'A' ||
        e.key === 'd' ||
        e.key === 'D' ||
        e.key === 's' ||
        e.key === 'S'
      ) {
        e.preventDefault();
        pressedKeysRef.current.add(code);
        if (e.key === 'a' || e.key === 'A') pressedKeysRef.current.add('KeyA');
        if (e.key === 'd' || e.key === 'D') pressedKeysRef.current.add('KeyD');
        if (e.key === 's' || e.key === 'S') pressedKeysRef.current.add('KeyS');
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      const code = e.code || e.key;
      pressedKeysRef.current.delete(code);
      if (e.key === 'a' || e.key === 'A') pressedKeysRef.current.delete('KeyA');
      if (e.key === 'd' || e.key === 'D') pressedKeysRef.current.delete('KeyD');
      if (e.key === 's' || e.key === 'S') pressedKeysRef.current.delete('KeyS');
    };
    const onBlur = () => {
      pressedKeysRef.current.clear();
      activePointersRef.current.clear();
      analogPointerIdRef.current = null;
      analogSteerRef.current = null;
      setAnalogSteerUi(0);
    };
    const onDeterministicStep = (ev: Event) => {
      const detail = (ev as CustomEvent<{
        steps?: number;
        dtMs?: number;
        p1?: ThrusterInput;
        p2?: ThrusterInput;
        autoPilotP1?: boolean;
        autoPilotP2?: boolean;
      }>).detail;
      const steps = Math.max(1, Math.min(6000, detail?.steps ?? 1));
      const dtMs = detail?.dtMs ?? 16.67;
      const p1Kart = raceRef.current.karts[0]!;
      const p2Kart = raceRef.current.karts[1];
      const prevP1Human = p1Kart.isHuman;
      const prevP2Human = p2Kart?.isHuman ?? false;
      if (detail?.autoPilotP1) {
        (p1Kart as { isHuman: boolean }).isHuman = false;
      }
      if (detail?.autoPilotP2 && p2Kart) {
        (p2Kart as { isHuman: boolean }).isHuman = false;
      }
      try {
        for (let i = 0; i < steps; i += 1) {
          stepRaceState(
            raceRef.current,
            {
              0: detail?.p1 ?? { left: false, right: false },
              1: detail?.p2 ?? { left: false, right: false },
            },
            dtMs,
          );
          for (const p of raceRef.current.lastEvents.portalCrossed) {
            if (p.slot === (activeKartRoom?.mySlot ?? 0)) {
              getSharedArcadeAudio().cutToPlaylist(
                getMicroKartPlaylistForCircuit(p.toCircuitId, p.toReversed),
                0.2,
              );
            }
          }
          // Re-evaluate race finish using true human roles when autopiloting human slots in tests
          if (raceRef.current.format === 'grand-prix' && (detail?.autoPilotP1 || detail?.autoPilotP2)) {
            const p1Done = !prevP1Human || p1Kart.finishMs !== null;
            const p2Done = !prevP2Human || (p2Kart?.finishMs ?? null) !== null;
            if (p1Done && p2Done) {
              raceRef.current.status = 'finished';
              raceRef.current.winnerSlot =
                raceRef.current.karts.find((k) => k.place === 1)?.slot ?? 0;
              break;
            }
          }
          if (raceRef.current.format === 'marathon' && raceRef.current.status === 'finished') {
            break;
          }
        }
      } finally {
        (p1Kart as { isHuman: boolean }).isHuman = prevP1Human;
        if (p2Kart) {
          (p2Kart as { isHuman: boolean }).isHuman = prevP2Human;
        }
      }
      // Snap chase cameras straight behind karts after deterministic jumps (including across portals!)
      cam1Ref.current.initialized = false;
      cam2Ref.current.initialized = false;
      updateChaseCamera(cam1Ref.current, raceRef.current.karts[0]!, dtMs / 1000);
      if (raceRef.current.karts[1]) {
        updateChaseCamera(cam2Ref.current, raceRef.current.karts[1], dtMs / 1000);
      }
      syncHudFromRace(raceRef.current, activeKartRoom?.mySlot ?? 0);
    };

    const onCameraOrbit = (ev: Event) => {
      const detail = (ev as CustomEvent<{
        orbitYawOffset?: number | null;
        orbitDist?: number;
        orbitHeight?: number;
      }>).detail;
      if (detail?.orbitYawOffset === null || detail?.orbitYawOffset === undefined) {
        cam1Ref.current.orbitYawOffset = undefined;
      } else {
        cam1Ref.current.orbitYawOffset = detail.orbitYawOffset;
        cam1Ref.current.orbitDist = detail.orbitDist;
        cam1Ref.current.orbitHeight = detail.orbitHeight;
      }
      updateChaseCamera(cam1Ref.current, raceRef.current.karts[0]!, 1);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    window.addEventListener('yolo:kart:step', onDeterministicStep as EventListener);
    window.addEventListener('yolo:kart:camera', onCameraOrbit as EventListener);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('yolo:kart:step', onDeterministicStep as EventListener);
      window.removeEventListener('yolo:kart:camera', onCameraOrbit as EventListener);
    };
  }, [activeKartRoom, circuitId, isOnline2P, localMode, overlayOpen, paused, resetRace, syncHudFromRace]);

  const readCurrentHumanInputs = useCallback((): Record<number, ThrusterInput> => {
    const keys = pressedKeysRef.current;
    const p1Left = keys.has('KeyA') || (!isSplit2P && keys.has('ArrowLeft'));
    const p1Right = keys.has('KeyD') || (!isSplit2P && keys.has('ArrowRight'));
    const p1Brake = keys.has('KeyS') || (!isSplit2P && keys.has('ArrowDown')) || touchBrakeRef.current;

    const p2Left = isSplit2P && keys.has('ArrowLeft');
    const p2Right = isSplit2P && keys.has('ArrowRight');
    const p2Brake = isSplit2P && keys.has('ArrowDown');

    const p1Analog = analogSteerRef.current;
    const p1Input: ThrusterInput =
      p1Analog !== null
        ? { left: p1Analog < -0.08, right: p1Analog > 0.08, brake: p1Brake, steerAnalog: p1Analog }
        : { left: p1Left, right: p1Right, brake: p1Brake };

    const myOnlineSlot =
      isOnline8PPlaying && myOnline8PSlot !== null
        ? myOnline8PSlot
        : isOnline2P && activeKartRoom
          ? activeKartRoom.mySlot
          : 0;
    if (isOnline8PPlaying || isOnline2P) {
      return isOnline8PSpectator ? {} : { [myOnlineSlot]: p1Input };
    }
    return {
      0: p1Input,
      1: { left: p2Left, right: p2Right, brake: p2Brake },
    };
  }, [activeKartRoom, isOnline2P, isOnline8PPlaying, isOnline8PSpectator, isSplit2P, myOnline8PSlot]);

  // WebGL2 renderer lifecycle (with automatic fallback to 2D canvas if unavailable or unrecoverable)
  useEffect(() => {
    if (rendererBackend !== 'webgl2') {
      webglRendererRef.current?.dispose();
      webglRendererRef.current = null;
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    let fellBack = false;
    const glRenderer = new MicroKartWebGL2Renderer(canvas, () => {
      fellBack = true;
      setRendererBackend('canvas2d');
    });
    if (!fellBack && glRenderer.isReady) {
      webglRendererRef.current = glRenderer;
    } else if (!fellBack) {
      glRenderer.dispose();
      setRendererBackend('canvas2d');
    }
    return () => {
      glRenderer.dispose();
      if (webglRendererRef.current === glRenderer) {
        webglRendererRef.current = null;
      }
    };
  }, [rendererBackend]);

  // Main 60/120fps 3D simulation & WebGL2 render loop (#428):
  // - ResizeObserver caches canvas CSS dimensions (ZERO per-frame getBoundingClientRect reflow!)
  // - 120Hz fixed-timestep physics accumulator keeps frame pacing rock-solid across 60/120/144Hz monitors
  // - Smart 720p-1080p backing resolution cap + adaptive dynamic scaling + GPU bilinear upscaling
  // - Staggered circuit VBO/VAO pre-warming eliminates first-portal hitches
  useEffect(() => {
    let rafId = 0;
    let lastTime = performance.now();
    let hudThrottleMs = 0;
    let simAccumulatorMs = 0;
    const FIXED_STEP_MS = 1000 / 120; // 8.333ms crisp 120Hz physics substeps

    // Cached canvas CSS box updated only on actual resize (no per-frame forced layout!)
    let cachedCssW = 960;
    let cachedCssH = 540;
    const updateCachedCanvasSize = () => {
      const c = canvasRef.current;
      if (!c) return;
      const rect = c.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        cachedCssW = Math.max(320, Math.round(rect.width));
        cachedCssH = Math.max(220, Math.round(rect.height));
        viewportCssSizeRef.current.w = cachedCssW;
        viewportCssSizeRef.current.h = cachedCssH;
      }
    };
    updateCachedCanvasSize();
    const ro =
      typeof ResizeObserver !== 'undefined' && canvasRef.current
        ? new ResizeObserver(() => updateCachedCanvasSize())
        : null;
    if (ro && canvasRef.current) {
      ro.observe(canvasRef.current);
    }

    // Adaptive MSAA resolution tier (#428, #434):
    // Renders crisp 720p with hardware MSAA (~0.92M px) + GPU bilinear 2D upscaling to native screen,
    // stepping smoothly down to 540p (~0.52M px) if frame delta exceeds 18.5ms so 60/120fps stays locked!
    let emaFrameMs = 16.67;
    let slowFrames = 0;
    let fastFrames = 0;
    let maxBackingH = 720;

    const frame = (now: number) => {
      const rawDt = now - lastTime;
      lastTime = now;
      const dtMs = Math.min(40, Math.max(0, rawDt));

      // Adaptive dynamic resolution governor (720p MSAA default <-> 540p low-load fallback)
      if (rawDt > 1 && rawDt < 120) {
        emaFrameMs = emaFrameMs * 0.9 + rawDt * 0.1;
        if (emaFrameMs > 18.5) {
          slowFrames += 1;
          fastFrames = 0;
          if (slowFrames >= 20 && maxBackingH > 540) {
            maxBackingH = 540;
            slowFrames = 0;
          }
        } else if (emaFrameMs < 13.5) {
          fastFrames += 1;
          slowFrames = 0;
          if (fastFrames >= 90 && maxBackingH < 720) {
            maxBackingH = 720;
            fastFrames = 0;
          }
        }
      }

      const race = raceRef.current;
      const focusSlot = isOnline8PPlaying
        ? myOnline8PSlot ?? Math.max(0, Math.min(race.karts.length - 1, spectateSlot))
        : isOnline2P && activeKartRoom
          ? activeKartRoom.mySlot
          : 0;
      const canAdvance = isOnline8PPlaying
        ? countdown <= 0
        : !paused &&
          !overlayOpen &&
          !isReadyCheck &&
          !isInviting &&
          !isOnline8PWaiting &&
          !isNetworkPaused &&
          countdown <= 0;

      // Pre-warm remaining circuit VBO/VAOs 1 per frame during countdown/paused/early race so portals NEVER stutter!
      const glRendererForWarm = rendererBackend === 'webgl2' ? webglRendererRef.current : null;
      if (glRendererForWarm && glRendererForWarm.isReady && (!canAdvance || race.elapsedMs < 3500)) {
        glRendererForWarm.prewarmNextCircuit();
      }

      if (canAdvance) {
        const inputs = readCurrentHumanInputs();
        // Delta-on-change input uplink (+ 2Hz heartbeat) to authoritative 8P server (#438)
        if (isOnline8PPlaying && myOnline8PSlot !== null) {
          const myIn = inputs[myOnline8PSlot] ?? { left: false, right: false, brake: false };
          const key = `${myIn.left ? 1 : 0}${myIn.right ? 1 : 0}${myIn.brake ? 1 : 0}${
            myIn.steerAnalog !== undefined ? myIn.steerAnalog.toFixed(2) : ''
          }`;
          if (key !== lastSentInputKeyRef.current || now - lastSentInputAtRef.current >= 450) {
            lastSentInputKeyRef.current = key;
            lastSentInputAtRef.current = now;
            getSharedNetplay().sendKartInput(myIn);
          }
        }
        simAccumulatorMs = Math.min(40, simAccumulatorMs + dtMs);
        let stepped = false;
        while (simAccumulatorMs >= FIXED_STEP_MS) {
          simAccumulatorMs -= FIXED_STEP_MS;
          if (race.mode === 'online-8p') {
            stepOnlineClientFrame(
              race,
              myOnline8PSlot,
              myOnline8PSlot !== null
                ? (inputs[myOnline8PSlot] ?? { left: false, right: false, brake: false })
                : null,
              FIXED_STEP_MS,
            );
          } else {
            stepRaceState(race, inputs, FIXED_STEP_MS);
          }
          stepped = true;

          // Seamless Portal Camera Handoff + Warp Flash + Crisp Per-Portal Music Cut-Over (#412, #414)
          for (const p of race.lastEvents.portalCrossed) {
            const fromC = getCircuit(p.fromCircuitId, p.fromReversed);
            const toC = getCircuit(p.toCircuitId, p.toReversed);
            if (p.slot === focusSlot) {
              const warped = transformPoseThroughPortal(cam1Ref.current, fromC, toC);
              cam1Ref.current.x = warped.x;
              cam1Ref.current.y = warped.y;
              cam1Ref.current.z = warped.z;
              cam1Ref.current.yaw = warped.yaw;
              setPortalFlashKey((k) => k + 1);
              const audio = getSharedArcadeAudio();
              audio.cutToPlaylist(getMicroKartPlaylistForCircuit(p.toCircuitId, p.toReversed), 0.2);
              const focusKart = race.karts[focusSlot]!;
              const nextPortal = getMarathonStageForKart(race, focusKart, p.toStageIndex + 1);
              audio.preloadTrack(
                getMicroKartPlaylistForCircuit(nextPortal.circuitId, nextPortal.reversed)[0],
              );
              syncHudFromRace(race, focusSlot);
            } else if (isSplit2P && p.slot === 1) {
              const warped = transformPoseThroughPortal(cam2Ref.current, fromC, toC);
              cam2Ref.current.x = warped.x;
              cam2Ref.current.y = warped.y;
              cam2Ref.current.z = warped.z;
              cam2Ref.current.yaw = warped.yaw;
              syncHudFromRace(race, focusSlot);
            }
          }
          if (race.lastEvents.eliminated.length > 0) {
            const lastKo = race.lastEvents.eliminated[race.lastEvents.eliminated.length - 1]!;
            setKoToast(`KO! ${lastKo.name} lapped out (${ordinalPlace(lastKo.place)})`);
            syncHudFromRace(race, focusSlot);
          }

          // Trigger procedural Web Audio events
          const synth = synthRef.current;
          if (synth) {
            for (const b of race.lastEvents.boostTriggered) {
              if (b.slot === focusSlot || (isSplit2P && b.slot === 1)) {
                synth.playBoost(b.kind);
              }
            }
            for (const l of race.lastEvents.lapCompleted) {
              if (l.slot === focusSlot || (isSplit2P && l.slot === 1)) {
                synth.playLap(l.finished);
              }
            }
            if (race.lastEvents.bumped) {
              synth.playBump();
            }
          }
        }

        if (stepped) {
          const synth = synthRef.current;
          if (synth) {
            const fk = race.karts[focusSlot]!;
            synth.updateEngine(
              fk.speed,
              fk.boostTimer > 0,
              fk.driftCharge > 0.08,
              race.status === 'racing',
            );
          }
        }

        if (race.status === 'finished' && !finishAwardedRef.current) {
          finishAwardedRef.current = true;
          if ((isSplit2P || isOnline2P) && (race.winnerSlot === 0 || race.winnerSlot === 1)) {
            const winIdx = race.winnerSlot;
            setWins((prev) => (winIdx === 0 ? [prev[0] + 1, prev[1]] : [prev[0], prev[1] + 1]));
          }
          syncHudFromRace(race, focusSlot);
        }
      } else {
        simAccumulatorMs = 0;
        synthRef.current?.updateEngine(0, false, false, false);
      }

      updateChaseCamera(cam1Ref.current, race.karts[focusSlot]!, Math.max(0.004, dtMs / 1000));
      if (isSplit2P && race.karts[1]) {
        updateChaseCamera(cam2Ref.current, race.karts[1], Math.max(0.004, dtMs / 1000));
      }

      // Render 3D viewport(s) at capped 720p-1080p resolution (GPU bilinear upscales cleanly to native Retina/4K!)
      const canvas = canvasRef.current;
      if (canvas) {
        const cssW = cachedCssW;
        const cssH = cachedCssH;
        const nativeDpr = window.devicePixelRatio || 1;
        const maxBackingW = Math.round((maxBackingH * 16) / 9);
        const resScale = Math.min(nativeDpr, 1.5, maxBackingW / cssW, maxBackingH / cssH);
        const effScale = Math.max(0.5, resScale);
        const targetW = Math.max(320, Math.round(cssW * effScale));
        const targetH = Math.max(220, Math.round(cssH * effScale));
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }

        const glRenderer = rendererBackend === 'webgl2' ? webglRendererRef.current : null;
        if (glRenderer && glRenderer.isReady) {
          if (isSplit2P) {
            const halfPxW = Math.floor(targetW / 2);
            glRenderer.renderViewport(race, 0, cam1Ref.current, 0, 0, halfPxW - 1, targetH, now);
            glRenderer.renderViewport(
              race,
              1,
              cam2Ref.current,
              halfPxW + 1,
              0,
              targetW - halfPxW - 1,
              targetH,
              now,
            );
          } else {
            glRenderer.renderViewport(race, focusSlot, cam1Ref.current, 0, 0, targetW, targetH, now);
          }
        } else if (rendererBackend === 'canvas2d') {
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.save();
            ctx.scale(effScale, effScale);
            if (isSplit2P) {
              const halfW = Math.floor(cssW / 2);
              renderKartViewport(ctx, race, 0, cam1Ref.current, 0, 0, halfW - 1, cssH, now);
              renderKartViewport(
                ctx,
                race,
                1,
                cam2Ref.current,
                halfW + 1,
                0,
                cssW - halfW - 1,
                cssH,
                now,
              );
              ctx.fillStyle = '#070a10';
              ctx.fillRect(halfW - 1, 0, 2, cssH);
            } else {
              renderKartViewport(ctx, race, focusSlot, cam1Ref.current, 0, 0, cssW, cssH, now);
            }
            ctx.restore();
          }
        }
        // Sync floating distant kart portraits directly at 3D render FPS (60/120Hz, zero React lag! #434, #440)
        const vpHalfW = isSplit2P ? Math.floor(cssW / 2) : cssW;
        syncDistantMarkersDom(race, focusSlot, cam1Ref.current, vpHalfW, cssH, distantDomP1Ref.current, paused);
        if (isSplit2P && race.karts[1]) {
          syncDistantMarkersDom(race, 1, cam2Ref.current, cssW - vpHalfW, cssH, distantDomP2Ref.current, paused);
        }
      }

      hudThrottleMs += dtMs;
      if (hudThrottleMs >= 50) {
        hudThrottleMs = 0;
        syncHudFromRace(race, focusSlot);
      }

      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [
    activeKartRoom,
    countdown,
    isInviting,
    isNetworkPaused,
    isOnline2P,
    isOnline8PPlaying,
    isOnline8PWaiting,
    isReadyCheck,
    isSplit2P,
    myOnline8PSlot,
    overlayOpen,
    paused,
    readCurrentHumanInputs,
    rendererBackend,
    spectateSlot,
    syncHudFromRace,
  ]);
  const updateSteerFromClientX = (clientX: number, rect: DOMRect) => {
    if (rect.width <= 0) return;
    const norm = ((clientX - rect.left) / rect.width) * 2 - 1;
    const clamped = Math.max(-1, Math.min(1, norm));
    // Crisp 4% center deadzone so tapping center drives straight cleanly
    const val = Math.abs(clamped) < 0.04 ? 0 : clamped;
    analogSteerRef.current = val;
    setAnalogSteerUi(val);
  };

  const handleStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (
      paused ||
      overlayOpen ||
      isSplit2P ||
      isOnline8PWaiting ||
      isOnline8PSpectator ||
      raceStatus === 'finished'
    ) {
      return;
    }
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        'button, a, input, [role="dialog"], .game-pause-backdrop, .kart-spectator-bar, .game-stage-bar, .netplay-toast-stack, .kart-touch-brake-btn',
      )
    ) {
      return;
    }
    analogPointerIdRef.current = e.pointerId;
    updateSteerFromClientX(e.clientX, e.currentTarget.getBoundingClientRect());
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture error
    }
  };

  const handleStagePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (analogPointerIdRef.current !== e.pointerId) return;
    updateSteerFromClientX(e.clientX, e.currentTarget.getBoundingClientRect());
  };

  const handleStagePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    activePointersRef.current.clear();
    if (analogPointerIdRef.current !== e.pointerId) return;
    analogPointerIdRef.current = null;
    analogSteerRef.current = null;
    setAnalogSteerUi(0);
  };

  const updateAnalogSliderFromPointer = (e: ReactPointerEvent<HTMLDivElement>) => {
    updateSteerFromClientX(e.clientX, e.currentTarget.getBoundingClientRect());
  };

  const handleSliderPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (paused || overlayOpen || raceStatus === 'finished') return;
    analogPointerIdRef.current = e.pointerId;
    updateAnalogSliderFromPointer(e);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic pointer events in tests may omit active pointer registration
    }
  };

  const handleSliderPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (analogPointerIdRef.current !== e.pointerId) return;
    e.stopPropagation();
    updateAnalogSliderFromPointer(e);
  };

  const handleSliderPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (analogPointerIdRef.current !== e.pointerId) return;
    e.stopPropagation();
    analogPointerIdRef.current = null;
    analogSteerRef.current = null;
    setAnalogSteerUi(0);
  };

  const isMarathon = raceFormat === 'marathon';
  const canSelectOnline2P =
    isOnline2P || isInviting || netplay.onlineCount >= 2;
  const activeCircuitTitle = isMarathon
    ? `🌀 #${p1Hud.stageIndex + 1} · ${formatCircuitTitle(p1Hud.stageCircuitId, p1Hud.stageReversed)}`
    : formatCircuitTitle(circuitId, reversed);
  const p1SpeedColor = speedToColorHex(p1Hud.speedMps);
  const p2SpeedColor = speedToColorHex(p2Hud.speedMps);

  return (
    <div
      className="kart-stage"
      data-testid="micro-kart-stage"
      data-mode={effectiveMode}
      data-format={raceFormat}
      data-circuit={isMarathon ? p1Hud.stageCircuitId : circuitId}
      data-stage={p1Hud.stageIndex}
      data-reversed={(isMarathon ? p1Hud.stageReversed : reversed) ? 'true' : 'false'}
      onPointerDown={handleStagePointerDown}
      onPointerMove={handleStagePointerMove}
      onPointerUp={handleStagePointerUp}
      onPointerCancel={handleStagePointerUp}
    >
      <canvas
        key={rendererBackend}
        ref={canvasRef}
        className="kart-canvas"
        data-testid="kart-canvas"
        data-renderer={rendererBackend}
        role="img"
        aria-label={`Micro Kart 3D circuit ${activeCircuitTitle}, mode ${effectiveMode}`}
      />

      {portalFlashKey > 0 ? (
        <div key={portalFlashKey} className="kart-portal-flash" aria-hidden="true" />
      ) : null}

      {koToast && !paused ? (
        <div className="kart-ko-toast" role="status" aria-live="polite" data-testid="kart-ko-toast">
          {koToast}
        </div>
      ) : null}

      {/* Top header strip matching sibling games */}
      <header className="kart-header">
        <div className="row">
          <h2 className="stack-title">Micro Kart</h2>
          <span className="kart-circuit-pill" data-testid="kart-circuit-label">
            {activeCircuitTitle}
          </span>
          {isSplit2P || isOnline2P ? (
            <span className="sb-tally" aria-live="polite">
              P1 {wins[0]} — {wins[1]} P2
            </span>
          ) : null}
        </div>
      </header>

      {/* Vertical Left-Side Lap Progress Standings Rail — Flush-Left Single Column, Simultaneous L1/L2 Wrap-Around (#406, #422, #424, #432) */}
      {!paused && standings.length > 0 ? (() => {
        // Active racers on ANY lap (L1, L2, L3...) wrap simultaneously 0% -> 100% along the vertical bar!
        // ZERO horizontal jumping (`left: 16px` always!); gentle vertical-only separation ensures two racers
        // at the exact same wrapped % (e.g. an L1 racer and an L2 racer!) are BOTH clearly readable together.
        const activeEntries = standings.filter((e) => !e.eliminated);
        const eliminatedEntries = standings.filter((e) => e.eliminated);
        const sortedActive = [...activeEntries].sort((a, b) => {
          return a.verticalProgress - b.verticalProgress || b.place - a.place;
        });
        const minGap = isSplit2P ? 7.2 : 5.4;
        const placed = sortedActive.map((entry) => ({
          entry,
          exactPct: entry.verticalProgress * 100,
          labelBottom: entry.verticalProgress * 100,
        }));
        // Gentle symmetric vertical-only pass (keeps portraits anchored near exact % without ever jumping right!)
        for (let pass = 0; pass < 4; pass += 1) {
          for (let i = 1; i < placed.length; i += 1) {
            const diff = placed[i]!.labelBottom - placed[i - 1]!.labelBottom;
            if (diff < minGap) {
              const push = (minGap - diff) * 0.5;
              placed[i - 1]!.labelBottom -= push;
              placed[i]!.labelBottom += push;
            }
          }
          // Keep cleanly inside [2%, 98%] without piling on top of each other at either edge
          if (placed.length > 0 && placed[0]!.labelBottom < 2) {
            const shift = 2 - placed[0]!.labelBottom;
            for (const p of placed) p.labelBottom += shift;
          }
          if (placed.length > 0 && placed[placed.length - 1]!.labelBottom > 98) {
            const shift = placed[placed.length - 1]!.labelBottom - 98;
            for (const p of placed) p.labelBottom -= shift;
          }
          for (let i = placed.length - 2; i >= 0; i -= 1) {
            const diff = placed[i + 1]!.labelBottom - placed[i]!.labelBottom;
            if (diff < minGap) {
              placed[i]!.labelBottom = placed[i + 1]!.labelBottom - minGap;
            }
          }
        }
        return (
          <aside
            className={isSplit2P ? 'kart-standings-rail is-compact' : 'kart-standings-rail'}
            aria-label="Live race standings"
            data-testid="kart-standings-rail"
          >
            {/* Vertical lap progress spine (divided into 8 equal track segments in Portal Marathon!) */}
            <div className="kart-rail-spine" aria-hidden="true">
              {isMarathon
                ? [1, 2, 3, 4, 5, 6, 7].map((seg) => (
                    <span
                      key={seg}
                      className="kart-rail-tick"
                      style={{ bottom: `${(seg / MARATHON_CYCLE_STAGES) * 100}%` }}
                    />
                  ))
                : null}
              {placed.map(({ entry, exactPct }) => (
                <span
                  key={`pip-${entry.slot}`}
                  className="kart-rail-pip"
                  style={{ bottom: `${exactPct.toFixed(2)}%`, background: entry.mapColor }}
                />
              ))}
            </div>
            {placed.map(({ entry, exactPct, labelBottom }) => {
              const isFocusRow = entry.humanTag === 'YOU' || entry.humanTag === 'P1';
              return (
                <div
                  key={entry.slot}
                  className={
                    isFocusRow
                      ? 'kart-standing-row is-focus'
                      : entry.place === 1
                        ? 'kart-standing-row is-first'
                        : entry.place >= activeEntries.length
                          ? 'kart-standing-row is-last'
                          : 'kart-standing-row'
                  }
                  style={{
                    bottom: `${Math.max(1, Math.min(99, labelBottom)).toFixed(2)}%`,
                    zIndex: isFocusRow ? 24 : entry.isHuman ? 20 : 12 - entry.place,
                  }}
                  data-testid={`kart-standing-slot-${entry.slot}`}
                  data-place={entry.place}
                  data-mood={entry.mood}
                  data-character={entry.character}
                  data-circuit={entry.circuitId}
                  data-lap={entry.lapNumber}
                  data-progress-pct={exactPct.toFixed(2)}
                >
                  <KartDriverPortrait
                    character={entry.character}
                    mood={entry.mood}
                    size={isSplit2P ? 22 : 24}
                  />
                  <span className="kart-standing-compact">
                    <strong className="kart-standing-rank">{ordinalPlace(entry.place)}</strong>
                    <span
                      className="kart-standing-meta"
                      data-testid={`kart-standing-lap-${entry.slot}`}
                    >
                      L{entry.lapNumber}
                    </span>
                  </span>
                </div>
              );
            })}
            {eliminatedEntries.length > 0 ? (
              <div className="kart-rail-eliminated" aria-label="Knocked out racers">
                KO: {eliminatedEntries.length}
              </div>
            ) : null}
          </aside>
        );
      })() : null}

      {/* Primary Viewport HUD (Full screen in 1P / Online, Left half in 2P Side-by-Side Split-Screen) */}
      <div
        className={isSplit2P ? 'kart-hud-layer is-left-half' : 'kart-hud-layer'}
        data-testid="kart-p1-hud"
      >
        {/* Pre-mounted 60/120fps on-screen distant & space-fighter edge-of-screen rival portraits (#432, #434, #442) */}
        <div className="kart-distant-layer" aria-hidden="true">
          {KART_DRIVERS.map((drv) => (
            <div
              key={drv.id}
              className="kart-distant-marker"
              style={{ opacity: 0, display: 'none' }}
              data-visible="false"
              data-edge="false"
              data-testid={`kart-distant-marker-${drv.id}`}
              ref={(node) => {
                if (node) {
                  const distEl = node.querySelector('.kart-distant-dist') as HTMLSpanElement;
                  const arrowEl = node.querySelector('.kart-distant-arrow') as HTMLSpanElement;
                  const prev = distantDomP1Ref.current.get(drv.id);
                  distantDomP1Ref.current.set(drv.id, {
                    root: node,
                    dist: distEl,
                    arrow: arrowEl,
                    lastText: prev?.lastText ?? '',
                    isEdge: node.dataset.edge === 'true',
                  });
                } else {
                  distantDomP1Ref.current.delete(drv.id);
                }
              }}
            >
              <div className="kart-distant-badge">
                <span className="kart-distant-arrow" aria-hidden="true">▲</span>
                <KartDriverPortrait character={drv.id} mood="normal" size={26} />
              </div>
              <span className="kart-distant-dist" />
            </div>
          ))}
        </div>
        <div className="kart-hud-top-right">
          <div className="kart-telemetry-card" data-testid="kart-p1-telemetry">
            <span
              className={p1Hud.place === 1 ? 'kart-place-badge is-first' : 'kart-place-badge'}
              data-testid="kart-p1-place"
            >
              {ordinalPlace(p1Hud.place)}
            </span>
            <div className="kart-telemetry-item">
              <span className="stack-label">Driver</span>
              <span className="kart-telemetry-val" data-testid="kart-p1-driver">
                {p1Hud.driverName}
              </span>
            </div>
            <div className="kart-telemetry-item">
              <span className="stack-label">{isMarathon ? 'Big Lap' : 'Lap'}</span>
              <span className="kart-telemetry-val" data-testid="kart-p1-lap">
                {isMarathon
                  ? `L${Math.floor(p1Hud.stageIndex / MARATHON_CYCLE_STAGES) + 1} · ${(p1Hud.stageIndex % MARATHON_CYCLE_STAGES) + 1}/${MARATHON_CYCLE_STAGES}`
                  : `${p1Hud.lap}/${TOTAL_LAPS}`}
              </span>
            </div>
            <div className="kart-telemetry-item">
              <span className="stack-label">Speed</span>
              <span
                className="kart-telemetry-val"
                data-testid="kart-p1-speed"
                style={{ color: p1SpeedColor }}
              >
                {p1Hud.kmh} <small>km/h</small>
              </span>
            </div>
            {isMarathon ? (
              <>
                <div className="kart-telemetry-item">
                  <span className="stack-label">Alive</span>
                  <span className="kart-telemetry-val" data-testid="kart-marathon-alive">
                    {survivorsCount}/{standings.length || 8}
                  </span>
                </div>
                <div className="kart-telemetry-item">
                  <span className="stack-label">Gap</span>
                  <span
                    className={
                      marathonLeadGap >= MARATHON_CYCLE_STAGES - 2
                        ? 'kart-telemetry-val is-danger'
                        : 'kart-telemetry-val'
                    }
                    data-testid="kart-marathon-gap"
                  >
                    {marathonLeadGap.toFixed(1)}<small>/{MARATHON_CYCLE_STAGES}</small>
                  </span>
                </div>
              </>
            ) : (
              <div className="kart-telemetry-item">
                <span className="stack-label">Time</span>
                <span className="kart-telemetry-val">{formatRaceClock(elapsedHudMs)}</span>
              </div>
            )}
          </div>
          {!isSplit2P ? (
            isMarathon ? (
              <QuadCircuitOverviewMap activeCircuitId={p1Hud.stageCircuitId} arrows={mapDots} />
            ) : (
              <CircuitMiniMap
                circuitId={circuitId}
                reversed={reversed}
                dots={mapDots.filter((d) => d.circuitId === circuitId)}
              />
            )
          ) : null}
        </div>

        {/* P1 Portal Homing Hunter / Prey Notification (#422) */}
        {!paused && isMarathon && marathonHunt && p1Hud.finishMs === null ? (
          <KartHuntBanner
            testId="kart-p1-hunt-banner"
            hunt={marathonHunt}
            slot={isOnline2P && activeKartRoom ? activeKartRoom.mySlot : 0}
          />
        ) : null}

        {/* P1 In-Viewport Finish Placement Banner (non-blocking; stays inside top half in 2P!) */}
        {!paused && p1Hud.finishMs !== null ? (
          <KartFinishBanner
            testId="kart-p1-finish-banner"
            label={isSplit2P ? 'Player 1' : null}
            place={p1Hud.place}
            character={p1Hud.character}
            driverName={p1Hud.driverName}
            finishMs={p1Hud.finishMs}
            bestLapMs={p1Hud.bestLapMs}
            totalKarts={standings.length || 4}
            eliminated={p1Hud.eliminated}
            portalsCleared={isMarathon ? p1Hud.stageIndex : undefined}
          />
        ) : null}

        {!isOnline8PSpectator ? (
          <div className="kart-controls-dock">
          {!isSplit2P ? (
            <div className="kart-steer-deck">
              <F1Speedometer
                speedMps={p1Hud.speedMps}
                recommendedSpeedMps={p1Hud.recommendedSpeedMps}
                kmh={p1Hud.kmh}
              />
              <div
                className={analogSteerUi !== 0 ? 'kart-steer-band is-active' : 'kart-steer-band'}
                data-testid="kart-p1-steer-slider"
                role="slider"
                aria-label="Direct-position steering strip"
                aria-valuemin={-100}
                aria-valuemax={100}
                aria-valuenow={Math.round(analogSteerUi * 100)}
                onPointerDown={handleSliderPointerDown}
                onPointerMove={handleSliderPointerMove}
                onPointerUp={handleSliderPointerUp}
                onPointerCancel={handleSliderPointerUp}
              >
                <span className="kart-steer-band-edge is-left" aria-hidden="true">◀</span>
                <span className="kart-steer-band-edge is-right" aria-hidden="true">▶</span>
                <div className="kart-steer-band-center-line" aria-hidden="true" />
                {analogSteerUi !== 0 ? (
                  <div
                    className="kart-steer-band-fill"
                    style={
                      analogSteerUi < 0
                        ? {
                            right: '50%',
                            width: `${(Math.abs(analogSteerUi) * 50).toFixed(1)}%`,
                          }
                        : {
                            left: '50%',
                            width: `${(analogSteerUi * 50).toFixed(1)}%`,
                          }
                    }
                  />
                ) : null}
                <div className="kart-steer-band-wheel">
                  <F1SteeringYoke
                    yawRate={p1Hud.yawRate}
                    speedMps={p1Hud.speedMps}
                    leftPct={p1Hud.leftPct}
                    rightPct={p1Hud.rightPct}
                    braking={p1Hud.brakeOn}
                  />
                </div>
                {analogSteerUi !== 0 ? (
                  <div
                    className="kart-steer-band-finger"
                    style={{ left: `${((analogSteerUi + 1) * 50).toFixed(1)}%` }}
                  />
                ) : null}
              </div>
              <button
                type="button"
                className={touchBrakingUi || p1Hud.brakeOn ? 'kart-touch-brake-btn is-braking' : 'kart-touch-brake-btn'}
                data-testid="kart-p1-touch-brake"
                aria-label="Brake"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  touchBrakeRef.current = true;
                  setTouchBrakingUi(true);
                  try {
                    e.currentTarget.setPointerCapture(e.pointerId);
                  } catch {
                    // Ignore synthetic pointer capture error
                  }
                }}
                onPointerUp={(e) => {
                  e.stopPropagation();
                  touchBrakeRef.current = false;
                  setTouchBrakingUi(false);
                }}
                onPointerCancel={() => {
                  touchBrakeRef.current = false;
                  setTouchBrakingUi(false);
                }}
              >
                BRAKE
              </button>
            </div>
          ) : null}

          <div className="kart-thruster-row">
            <span
              className={p1Hud.turnLeftOn ? 'kart-thruster-pill is-firing' : 'kart-thruster-pill'}
              data-testid="kart-p1-turn-left"
              data-throttle={p1Hud.leftPct}
            >
              <span className="kart-thruster-fill" style={{ width: `${p1Hud.leftPct}%` }} />
              <span className="kart-thruster-text">
                ◀ L {p1Hud.leftPct}% · {isSplit2P ? 'A' : 'A / ←'}
              </span>
            </span>
            <span
              className={p1Hud.brakeOn ? 'kart-thruster-pill is-braking' : 'kart-thruster-pill'}
              data-testid="kart-p1-brake"
            >
              <span className="kart-thruster-text">▼ BRAKE · {isSplit2P ? 'S' : 'S / ↓'}</span>
            </span>
            <span
              className={p1Hud.turnRightOn ? 'kart-thruster-pill is-firing' : 'kart-thruster-pill'}
              data-testid="kart-p1-turn-right"
              data-throttle={p1Hud.rightPct}
            >
              <span className="kart-thruster-fill" style={{ width: `${p1Hud.rightPct}%` }} />
              <span className="kart-thruster-text">
                {isSplit2P ? 'D' : 'D / →'} · R {p1Hud.rightPct}% ▶
              </span>
            </span>
          </div>
        </div>
        ) : null}
      </div>

      {/* Right Viewport HUD + Vertical Divider in 2P Local Side-by-Side Split-Screen (#440) */}
      {isSplit2P ? <div className="kart-split-divider" aria-hidden="true" /> : null}
      {isSplit2P ? (
        <div className="kart-hud-layer is-right-half" data-testid="kart-p2-hud">
          <div className="kart-distant-layer" aria-hidden="true">
            {KART_DRIVERS.map((drv) => (
              <div
                key={drv.id}
                className="kart-distant-marker"
                style={{ opacity: 0, display: 'none' }}
                data-visible="false"
                data-edge="false"
                ref={(node) => {
                  if (node) {
                    const distEl = node.querySelector('.kart-distant-dist') as HTMLSpanElement;
                    const arrowEl = node.querySelector('.kart-distant-arrow') as HTMLSpanElement;
                    const prev = distantDomP2Ref.current.get(drv.id);
                    distantDomP2Ref.current.set(drv.id, {
                      root: node,
                      dist: distEl,
                      arrow: arrowEl,
                      lastText: prev?.lastText ?? '',
                      isEdge: node.dataset.edge === 'true',
                    });
                  } else {
                    distantDomP2Ref.current.delete(drv.id);
                  }
                }}
              >
                <div className="kart-distant-badge">
                  <span className="kart-distant-arrow" aria-hidden="true">▲</span>
                  <KartDriverPortrait character={drv.id} mood="normal" size={22} />
                </div>
                <span className="kart-distant-dist" />
              </div>
            ))}
          </div>
          <div className="kart-hud-top-right">
            <div className="kart-telemetry-card" data-testid="kart-p2-telemetry">
              <span
                className={p2Hud.place === 1 ? 'kart-place-badge is-first' : 'kart-place-badge'}
                data-testid="kart-p2-place"
              >
                {ordinalPlace(p2Hud.place)}
              </span>
              <div className="kart-telemetry-item">
                <span className="stack-label">Driver</span>
                <span className="kart-telemetry-val" data-testid="kart-p2-driver">
                  {p2Hud.driverName}
                </span>
              </div>
              <div className="kart-telemetry-item">
                <span className="stack-label">Lap</span>
                <span className="kart-telemetry-val" data-testid="kart-p2-lap">
                  {p2Hud.lap}/{TOTAL_LAPS}
                </span>
              </div>
              <div className="kart-telemetry-item">
                <span className="stack-label">Speed</span>
                <span
                  className="kart-telemetry-val"
                  data-testid="kart-p2-speed"
                  style={{ color: p2SpeedColor }}
                >
                  {p2Hud.kmh} <small>km/h</small>
                </span>
              </div>
            </div>
          </div>

          {/* P2 Independent Split-Screen Portal Homing Hunter / Prey Alert (#422) */}
          {!paused && isMarathon && marathonHunt && p2Hud.finishMs === null ? (
            <KartHuntBanner testId="kart-p2-hunt-banner" hunt={marathonHunt} slot={1} />
          ) : null}

          {/* P2 Independent Split-Screen In-Viewport Finish Banner */}
          {!paused && p2Hud.finishMs !== null ? (
            <KartFinishBanner
              testId="kart-p2-finish-banner"
              label="Player 2"
              place={p2Hud.place}
              character={p2Hud.character}
              driverName={p2Hud.driverName}
              finishMs={p2Hud.finishMs}
              bestLapMs={p2Hud.bestLapMs}
              totalKarts={standings.length || 4}
              eliminated={p2Hud.eliminated}
              portalsCleared={isMarathon ? p2Hud.stageIndex : undefined}
            />
          ) : null}

          <div className="kart-thruster-row">
            <span className={p2Hud.turnLeftOn ? 'kart-thruster-pill is-firing' : 'kart-thruster-pill'}>
              ◀ P2 TURN L · ←
            </span>
            <span className={p2Hud.brakeOn ? 'kart-thruster-pill is-braking' : 'kart-thruster-pill'}>
              ▼ BRAKE · ↓
            </span>
            <span className={p2Hud.turnRightOn ? 'kart-thruster-pill is-firing' : 'kart-thruster-pill'}>
              → · P2 TURN R ▶
            </span>
          </div>
        </div>
      ) : null}

      {/* 22-language neural TTS "Ready… / Go!" countdown */}
      {!paused && !isReadyCheck && !isInviting && countdown > 0 ? (
        <div
          className="arcade-countdown-backdrop"
          data-testid="arcade-countdown"
          data-lang={countdownLang.id}
          data-phase={countdown >= 2 ? 'ready' : 'go'}
          role="status"
          aria-live="polite"
        >
          <span className="arcade-countdown-flags" data-testid="arcade-countdown-flags" aria-hidden="true">
            {countdownLang.flags}
          </span>
          <span className="arcade-countdown-digit">
            {countdown >= 2 ? countdownLang.readyText : countdownLang.goText}
          </span>
        </div>
      ) : null}

      {/* Separate "Continue to Next Track" Popover appearing 5s after all players finish (#406) */}
      {!paused && raceStatus === 'finished' && nextTrackPopoverDelaySec <= 0 ? (
        <div
          className="stack-over kart-next-track-popover"
          role="dialog"
          aria-label="Continue to next track"
          data-testid="kart-next-track-popover"
        >
          <span className="game-pause-kicker">Race Complete</span>
          <div className="kart-next-track-title">Next Track · {nextStageTitle}</div>
          <div className="muted">
            {winnerSlot !== null
              ? `${raceRef.current.karts[winnerSlot]?.name ?? 'Leader'} took 1st Place`
              : 'Ready for the next circuit'}
          </div>
          <div className="game-pause-actions">
            <button
              type="button"
              className="primary"
              data-testid="kart-next-track-btn"
              onClick={advanceToNextTrack}
            >
              Continue · {nextStageTitle}
            </button>
            <button
              type="button"
              data-testid="kart-race-again-btn"
              onClick={() => {
                if (isOnline2P && activeKartRoom) {
                  resetRace(circuitId, '2p-online', activeKartRoom.seed + 1);
                } else {
                  resetRace(circuitId, localMode);
                }
              }}
            >
              Race again
            </button>
          </div>
        </div>
      ) : null}

      {/* 2P Online Matchmaking Waiting Card */}
      {isInviting ? (
        <div className="game-pause-backdrop">
          <div className="game-pause-menu" role="status" aria-live="polite" data-testid="kart-invite-waiting">
            <span className="game-pause-kicker">2P Online Circuit</span>
            <h3 className="game-pause-title">Waiting for racer…</h3>
            <p className="game-pause-copy">
              Invite broadcast to online players ({inviteSecondsLeft}s remaining).
            </p>
            <div className="game-pause-actions">
              <button
                type="button"
                onClick={() => {
                  void getSharedNetplay().cancelInvite();
                }}
              >
                Cancel invite
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* 2P Online Ready Check */}
      {isReadyCheck && activeKartRoom ? (
        <div className="game-pause-backdrop">
          <div className="game-pause-menu" role="dialog" aria-modal="true" aria-label="2P Ready Check">
            <span className="game-pause-kicker">2P Online Micro Kart</span>
            <h3 className="game-pause-title">vs. {activeKartRoom.opponent.name}</h3>
            <div className="game-pause-actions">
              <button
                type="button"
                className="primary"
                data-testid="kart-ready-btn"
                disabled={Boolean(activeKartRoom.players[activeKartRoom.mySlot]?.ready)}
                onClick={() => {
                  void getSharedNetplay().setReady();
                }}
              >
                {activeKartRoom.players[activeKartRoom.mySlot]?.ready ? 'Waiting for rival…' : 'Ready to Race!'}
              </button>
              <button
                type="button"
                onClick={() => {
                  void getSharedNetplay().leaveRoom();
                }}
              >
                Leave room
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* 8-Player Online Waiting Room Screen (#438) */}
      {isOnline8PWaiting && online8pRoom ? (
        <div className="game-pause-backdrop">
          <div
            className="game-pause-menu kart-lobby-card"
            role="dialog"
            aria-modal="true"
            aria-label="8P Online Micro Kart Waiting Lobby"
            data-testid="kart-online-waiting"
          >
            <div className="game-pause-head">
              <span className="game-pause-kicker">
                8P Online · {online8pRoom.players.length}/{online8pRoom.maxPlayers} Joined ·{' '}
                {Math.floor(lobbySecondsLeft / 60)}:{String(lobbySecondsLeft % 60).padStart(2, '0')}
              </span>
              <div className="game-pause-title">
                {isOnline8PSpectator ? 'Spectating Lobby' : 'Waiting for Racers'}
              </div>
              <span className="kart-lobby-meta">
                {online8pRoom.format === 'marathon' ? '🌀 Portal Marathon' : 'Grand Prix'} ·{' '}
                {SHORT_CIRCUIT_NAMES[online8pRoom.circuitId]}
                {online8pRoom.reversed ? ' ↺' : ''}
              </span>
            </div>

            <div className="kart-lobby-roster" data-testid="kart-lobby-roster">
              {online8pRoom.players.map((p) => (
                <div
                  key={p.id}
                  className={p.id === netplay.clientId ? 'kart-lobby-member is-me' : 'kart-lobby-member'}
                  data-testid={`kart-lobby-player-${p.slot}`}
                >
                  <KartDriverPortrait character={p.character} mood="happy" size={22} />
                  <span className="kart-lobby-member-name">
                    {p.name}
                    {p.id === netplay.clientId ? ' (You)' : ''}
                  </span>
                  <span className="kart-lobby-member-tag">
                    {p.isHost ? 'HOST' : getKartDriverSpec(p.character).driverName}
                  </span>
                </div>
              ))}
              {online8pRoom.spectators.length > 0 ? (
                <div className="kart-lobby-spectators">
                  👁 {online8pRoom.spectators.length} spectating
                </div>
              ) : null}
            </div>

            {!isOnline8PSpectator ? (
              <div className="game-pause-section">
                <span className="stack-label">Pick Companion (Unique per human)</span>
                <div className="filter-group kart-driver-picker" role="group" aria-label="Online driver selection">
                  {KART_DRIVERS.map((drv) => {
                    const taken = online8pRoom.takenCharacters[drv.id];
                    const takenByOther = Boolean(taken && taken.playerId !== netplay.clientId);
                    const isMine = Boolean(taken && taken.playerId === netplay.clientId);
                    return (
                      <button
                        key={drv.id}
                        type="button"
                        className={takenByOther ? 'kart-driver-choice is-taken' : 'kart-driver-choice'}
                        data-testid={`kart-lobby-driver-${drv.id}`}
                        aria-pressed={isMine}
                        disabled={takenByOther}
                        title={takenByOther ? `Chosen by ${taken!.playerName}` : drv.driverName}
                        onClick={() => {
                          setP1Character(drv.id);
                          void getSharedNetplay().selectKartCharacter(drv.id);
                        }}
                      >
                        <KartDriverPortrait character={drv.id} mood="normal" size={20} />
                        <span>{drv.driverName}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div className="game-pause-actions">
              {online8pRoom.hostId === netplay.clientId ? (
                <button
                  type="button"
                  className="primary game-menu-cta"
                  data-testid="kart-lobby-go-btn"
                  disabled={!online8pRoom.canStart}
                  onClick={() => void getSharedNetplay().startKartRace()}
                >
                  {online8pRoom.canStart
                    ? `Go! (${online8pRoom.players.length} Racers)`
                    : 'Waiting for 1+ Racer…'}
                </button>
              ) : isOnline8PSpectator ? (
                <button
                  type="button"
                  className="primary game-menu-cta"
                  data-testid="kart-spectator-join-btn"
                  onClick={() => void getSharedNetplay().joinKartRoom(p1Character)}
                >
                  Join Race
                </button>
              ) : (
                <div className="kart-lobby-waiting-hint">
                  Waiting for {online8pRoom.hostName} to press Go!…
                </div>
              )}
              <div className="game-pause-secondary">
                <button
                  type="button"
                  data-testid="kart-lobby-leave-btn"
                  onClick={() => {
                    void getSharedNetplay().leaveKartRoom();
                    setSharedGamePaused(true);
                  }}
                >
                  {online8pRoom.hostId === netplay.clientId ? 'Cancel' : 'Leave'}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Live Spectator Controls + Best-CPU Drop-In Takeover Bar (#438) */}
      {isOnline8PPlaying && isOnline8PSpectator && online8pRoom ? (
        <div className="kart-spectator-bar" data-testid="kart-spectator-bar">
          <div className="kart-spectator-info">
            <span className="kart-spectator-badge">👁 SPECTATING</span>
            <span className="kart-spectator-target" data-testid="kart-spectator-target">
              {ordinalPlace(p1Hud.place)} · {p1Hud.driverName}
            </span>
          </div>
          <div className="kart-spectator-actions">
            <button
              type="button"
              data-testid="kart-spectate-prev"
              onClick={() => setSpectateSlot((s) => (s + 7) % 8)}
            >
              ◀ Prev
            </button>
            <button
              type="button"
              data-testid="kart-spectate-next"
              onClick={() => setSpectateSlot((s) => (s + 1) % 8)}
            >
              Next ▶
            </button>
            <button
              type="button"
              className="primary"
              data-testid="kart-spectator-join-btn"
              disabled={online8pRoom.openCpuSeats <= 0}
              onClick={() => void getSharedNetplay().joinKartRoom(p1Character)}
            >
              {online8pRoom.openCpuSeats > 0 ? 'Join Race' : 'Full (8/8 Humans)'}
            </button>
            <button
              type="button"
              data-testid="kart-spectate-leave-btn"
              onClick={() => {
                void getSharedNetplay().leaveKartRoom();
                setSharedGamePaused(true);
              }}
            >
              Leave
            </button>
          </div>
        </div>
      ) : null}

      {/* Harmonized Start / Pause Menu (#436, #438) */}
      {paused && !isOnline8PWaiting ? (
        <div className="game-pause-backdrop">
          <div
            className="game-pause-menu"
            role="dialog"
            aria-modal="true"
            aria-label={hasStarted ? 'Game paused' : 'Micro Kart menu'}
            data-testid="game-pause-menu"
            data-menu-state={hasStarted ? 'paused' : 'start'}
            ref={pauseMenuRef}
          >
            <div className="game-pause-head">
              <span className="game-pause-kicker">
                {isOnline8PPlaying
                  ? `8P Online Live · ${online8pRoom?.players.length ?? 0}/8 Humans`
                  : hasStarted
                    ? 'Game Paused'
                    : 'Ready to Race'}
              </span>
              <div className="game-pause-title">{hasStarted ? 'Paused' : 'Micro Kart'}</div>
              {lobbyNotice ? (
                <span className="kart-lobby-notice" data-testid="kart-lobby-notice">
                  {lobbyNotice}
                </span>
              ) : null}
            </div>

            <div className="game-pause-section">
              <span className="stack-label">Mode</span>
              <div className="filter-group game-menu-pills" role="group" aria-label="Micro Kart player mode">
                <button
                  type="button"
                  data-testid="kart-1p-btn"
                  aria-pressed={!isSplit2P && !isOnline2P && !isInOnline8P && !isInviting}
                  onClick={() => {
                    setLobbyNotice(null);
                    if (isOnline2P) void getSharedNetplay().leaveRoom();
                    if (isInOnline8P) void getSharedNetplay().leaveKartRoom();
                    setLocalMode('1p');
                    resetRace(circuitId, '1p', undefined, undefined, undefined, undefined, undefined, undefined, true);
                  }}
                >
                  1P
                </button>
                {isDesktopKeyboard ? (
                  <button
                    type="button"
                    data-testid="kart-2p-local-btn"
                    aria-pressed={isSplit2P}
                    onClick={() => {
                      setLobbyNotice(null);
                      if (isOnline2P) void getSharedNetplay().leaveRoom();
                      if (isInOnline8P) void getSharedNetplay().leaveKartRoom();
                      setLocalMode('2p-local');
                      resetRace(circuitId, '2p-local', undefined, undefined, undefined, undefined, undefined, undefined, true);
                    }}
                  >
                    2P Split
                  </button>
                ) : null}
                <button
                  type="button"
                  data-testid="kart-2p-online-btn"
                  aria-pressed={isInOnline8P || isOnline2P || isInviting}
                  disabled={!online8pRoom && !canSelectOnline2P}
                  onClick={async () => {
                    setLobbyNotice(null);
                    if (isInOnline8P) {
                      await getSharedNetplay().leaveKartRoom();
                    } else if (online8pRoom) {
                      const res = await getSharedNetplay().joinKartRoom(p1Character);
                      if (res.room) setSharedGamePaused(false);
                    } else if (canSelectOnline2P) {
                      setLocalMode('1p');
                      const created = await getSharedNetplay().createKartLobby({
                        format: raceFormat,
                        circuitId,
                        reversed,
                        character: p1Character,
                      });
                      if (created) setSharedGamePaused(false);
                    }
                  }}
                >
                  {isInOnline8P
                    ? `Online (${online8pRoom?.players.length ?? 1}/8)`
                    : online8pRoom
                      ? online8pRoom.status === 'waiting'
                        ? `Join (${online8pRoom.players.length}/8)`
                        : 'Join Live'
                      : 'Online (8P)'}
                </button>
              </div>
              {online8pRoom && !isInOnline8P ? (
                <button
                  type="button"
                  className="kart-menu-spectate-btn"
                  data-testid="kart-menu-spectate-btn"
                  onClick={() => {
                    setLobbyNotice(null);
                    setSharedGamePaused(false);
                    void getSharedNetplay().spectateKartRoom();
                  }}
                >
                  👁 Spectate Live 8P Race ({online8pRoom.players.length}/8)
                </button>
              ) : null}
            </div>

            <div className="game-pause-section">
              <span className="stack-label">Race</span>
              <div className="filter-group game-menu-pills" role="group" aria-label="Race format and direction">
                <button
                  type="button"
                  data-testid="kart-format-gp"
                  aria-pressed={raceFormat === 'grand-prix'}
                  disabled={isInOnline8P}
                  onClick={() => {
                    setRaceFormat('grand-prix');
                    resetRace(circuitId, effectiveMode, undefined, undefined, undefined, undefined, reversed, 'grand-prix', true);
                  }}
                >
                  Grand Prix
                </button>
                <button
                  type="button"
                  data-testid="kart-format-marathon"
                  aria-pressed={raceFormat === 'marathon'}
                  disabled={isInOnline8P}
                  onClick={() => {
                    setRaceFormat('marathon');
                    resetRace(circuitId, effectiveMode, undefined, undefined, undefined, undefined, reversed, 'marathon', true);
                  }}
                >
                  🌀 Marathon
                </button>
                <button
                  type="button"
                  data-testid="kart-dir-reverse"
                  aria-pressed={reversed}
                  disabled={isInOnline8P}
                  onClick={() => {
                    const nextRev = !reversed;
                    setReversed(nextRev);
                    resetRace(circuitId, effectiveMode, undefined, undefined, undefined, undefined, nextRev, raceFormat, true);
                  }}
                >
                  ↺ Reverse
                </button>
              </div>
            </div>

            <div className="game-pause-section">
              <span className="stack-label">Track</span>
              <div className="filter-group game-menu-pills" role="group" aria-label="Circuit selection">
                {CIRCUIT_LIST.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    data-testid={`kart-circuit-${c.id}`}
                    aria-pressed={circuitId === c.id}
                    disabled={isInOnline8P}
                    onClick={() => {
                      setCircuitId(c.id);
                      resetRace(c.id, effectiveMode, undefined, undefined, undefined, undefined, reversed, raceFormat, true);
                    }}
                  >
                    {SHORT_CIRCUIT_NAMES[c.id]}
                  </button>
                ))}
              </div>
            </div>

            <div className="game-pause-section">
              <span className="stack-label">Driver</span>
              <div className="filter-group kart-driver-picker" role="group" aria-label="Driver selection">
                {KART_DRIVERS.map((drv) => {
                  const taken = online8pRoom?.takenCharacters[drv.id];
                  const takenByOther = Boolean(taken && taken.playerId !== netplay.clientId);
                  return (
                    <button
                      key={drv.id}
                      type="button"
                      className={takenByOther ? 'kart-driver-choice is-taken' : 'kart-driver-choice'}
                      data-testid={`kart-driver-${drv.id}`}
                      aria-pressed={p1Character === drv.id}
                      disabled={takenByOther || isOnline8PPlaying}
                      title={takenByOther ? `Chosen by ${taken!.playerName}` : drv.driverName}
                      onClick={() => {
                        setP1Character(drv.id);
                        resetRace(circuitId, effectiveMode, undefined, undefined, undefined, drv.id, reversed, raceFormat, true);
                      }}
                    >
                      <KartDriverPortrait character={drv.id} mood="normal" size={20} />
                      <span>{drv.driverName}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="game-pause-section">
              <span className="stack-label">Audio</span>
              <div className="filter-group game-menu-pills" role="group" aria-label="Audio controls">
                <button
                  type="button"
                  data-testid="pause-menu-sfx-btn"
                  aria-pressed={sfxOn}
                  onClick={() => setSharedSfxOn(!sfxOn)}
                >
                  {sfxOn ? 'Sound: On' : 'Sound: Off'}
                </button>
                <button
                  type="button"
                  data-testid="pause-menu-music-btn"
                  aria-pressed={musicOn}
                  onClick={() => {
                    const activeCircuitId = isMarathon ? p1Hud.stageCircuitId : circuitId;
                    const activeRev = isMarathon ? p1Hud.stageReversed : reversed;
                    getSharedArcadeAudio().setPlaylist(
                      getMicroKartPlaylistForCircuit(activeCircuitId, activeRev),
                    );
                    setSharedMusicOn(!musicOn, !paused);
                  }}
                >
                  {musicOn ? 'Music: On' : 'Music: Off'}
                </button>
              </div>
            </div>

            <div className="game-pause-actions">
              <button
                type="button"
                className="primary game-menu-cta"
                data-testid="pause-menu-resume"
                aria-label={!hasStarted ? 'Start race' : menuDirty ? 'Start new race' : 'Continue race'}
                onClick={() => {
                  setLobbyNotice(null);
                  if (getSharedMusicOn()) {
                    getSharedArcadeAudio().ensureContext();
                  }
                  if (!isOnline8PPlaying && (!hasStarted || menuDirty)) {
                    setHasStarted(true);
                    setMenuDirty(false);
                    triggerFreshCountdown();
                  } else if (!isOnline8PPlaying && countdown > 0) {
                    triggerFreshCountdown();
                  }
                  setSharedGamePaused(false);
                }}
              >
                {!hasStarted ? 'Start' : menuDirty ? 'Go!' : 'Continue'}
              </button>
              <div className="game-pause-secondary">
                {isOnline8PPlaying ? (
                  <button
                    type="button"
                    data-testid="kart-leave-online-btn"
                    onClick={() => {
                      void getSharedNetplay().leaveKartRoom();
                      setHasStarted(false);
                      setMenuDirty(false);
                    }}
                  >
                    Leave Online (CPU Takes Over)
                  </button>
                ) : hasStarted && !menuDirty ? (
                  <button
                    type="button"
                    data-testid="pause-menu-restart"
                    onClick={() => resetRace(circuitId, effectiveMode)}
                  >
                    Restart
                  </button>
                ) : null}
                <button
                  type="button"
                  data-testid="pause-menu-exit"
                  aria-label="Close Micro Kart"
                  onClick={() => {
                    if (isOnline2P) void getSharedNetplay().leaveRoom();
                    if (isInOnline8P) void getSharedNetplay().leaveKartRoom();
                    setSharedGamePaused(false);
                    onExit();
                  }}
                >
                  Home
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
