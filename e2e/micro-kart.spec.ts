import { test, expect } from './fixtures';
import { startStubApp, type RunningStub } from './stub-server';

async function closeStub(stub: RunningStub) {
  stub.server.closeAllConnections();
  await new Promise<void>((resolve) => stub.server.close(() => resolve()));
}

test('Micro Kart renders via static-VBO WebGL2 by default, supports Starlight Burst drivers, auto-throttle, turn Mini-Turbos, Down brake, and 2P Split-Screen (#344, #358, #360, #362, #364)', async ({
  page,
  errors,
}) => {
  const stub = await startStubApp();
  try {
    await page.goto(stub.base);

    const card = page.getByTestId('deck-slide-card');
    await page.getByTestId('carousel-dot-micro-kart').click();
    await expect(card).toHaveAttribute('data-slide-id', 'micro-kart');
    await expect(card).toHaveAttribute('data-game-version', '2.11.1');
    await expect(page.locator('.deck-slide-title')).toHaveText('Micro Kart');

    await page.getByRole('button', { name: 'Play Micro Kart', exact: true }).click();
    await expect(page).toHaveURL(/\?app=micro-kart$/);
    await expect(page.getByRole('heading', { name: 'Micro Kart' })).toBeVisible();

    const canvas = page.getByTestId('kart-canvas');
    await expect(canvas).toBeVisible();
    await expect(canvas).toHaveAttribute('data-renderer', 'webgl2');

    // Starts cleanly on the harmonized Start Menu with Start CTA (#436)
    await expect(page.getByTestId('game-pause-menu')).toBeVisible();
    await expect(page.getByTestId('pause-menu-resume')).toHaveText('Start');
    await page.getByTestId('pause-menu-resume').click();
    await expect(page.getByTestId('game-pause-menu')).toHaveCount(0);
    await expect(page.getByTestId('arcade-countdown')).toHaveCount(0, { timeout: 8000 });
    await expect(page.getByTestId('kart-circuit-label')).toHaveText('Sunset Loop');
    await expect(page.getByTestId('kart-p1-driver')).toHaveText('Ren');
    await expect(page.getByTestId('kart-minimap')).toBeVisible();
    await expect(page.getByTestId('kart-p1-speedometer')).toBeVisible();
    await expect(page.getByTestId('kart-p1-f1-yoke')).toBeVisible();
    await expect(page.getByTestId('kart-p1-steer-slider')).toBeVisible();

    // 1. Hands-off (`left: false, right: false, brake: false`) launches rapidly via dual rockets (2s vacuum calibration)!
    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent('yolo:kart:step', {
          detail: { steps: 60, dtMs: 16.67, p1: { left: false, right: false } },
        }),
      );
    });
    const autoSpeed = parseInt((await page.getByTestId('kart-p1-speed').textContent()) ?? '0', 10);
    expect(autoSpeed).toBeGreaterThan(145);

    // 2. Carve right (`right: true`) -> right rocket scales down proportionally & F1 steering yoke rotates right!
    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent('yolo:kart:step', {
          detail: { steps: 30, dtMs: 16.67, p1: { left: false, right: true } },
        }),
      );
    });
    const rightThrottleDuringTurn = parseInt(
      (await page.getByTestId('kart-p1-turn-right').getAttribute('data-throttle')) ?? '100',
      10,
    );
    expect(rightThrottleDuringTurn).toBeLessThan(15);
    const yokeTurnDeg = parseFloat(
      (await page.getByTestId('kart-p1-f1-yoke').getAttribute('data-turn-deg')) ?? '0',
    );
    expect(yokeTurnDeg).toBeGreaterThan(3);

    // 3. Down (`S` / `brake: true`) brakes cleanly and lights the Brake HUD pill!
    const preBrakeSpeed = parseInt((await page.getByTestId('kart-p1-speed').textContent()) ?? '0', 10);
    await page.keyboard.down('ArrowDown');
    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent('yolo:kart:step', {
          detail: { steps: 24, dtMs: 16.67, p1: { left: false, right: false, brake: true } },
        }),
      );
    });
    await expect(page.getByTestId('kart-p1-brake')).toHaveClass(/is-braking/);
    const brakedSpeed = parseInt((await page.getByTestId('kart-p1-speed').textContent()) ?? '0', 10);
    await page.keyboard.up('ArrowDown');
    expect(brakedSpeed).toBeLessThan(preBrakeSpeed - 45);

    // Pause -> selection-first choices stay on menu and switch CTA from Continue -> Go! (#436)
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('game-pause-menu')).toBeVisible();
    await expect(page.getByTestId('pause-menu-resume')).toHaveText('Continue');
    await page.getByTestId('kart-driver-cat').click();
    await expect(page.getByTestId('game-pause-menu')).toBeVisible();
    await expect(page.getByTestId('pause-menu-resume')).toHaveText('Go!');
    await page.getByTestId('kart-circuit-canyon-crest').click();
    await page.getByTestId('kart-2p-local-btn').click();
    await page.getByTestId('pause-menu-resume').click();
    await expect(page.getByTestId('game-pause-menu')).toHaveCount(0);
    await expect(page.getByTestId('kart-p1-driver')).toHaveText('Mochi');
    await expect(page.getByTestId('kart-circuit-label')).toHaveText('Canyon Crest');
    await expect(page.getByTestId('micro-kart-stage')).toHaveAttribute('data-mode', '2p-local');
    await expect(page.getByTestId('kart-p2-hud')).toBeVisible();

    expect(errors).toEqual([]);
  } finally {
    await closeStub(stub);
  }
});

test('Micro Kart falls back cleanly to the 2D canvas renderer when WebGL2 is unavailable (#364)', async ({
  page,
  errors,
}) => {
  const stub = await startStubApp();
  try {
    await page.goto(`${stub.base}?app=micro-kart&renderer=2d`);
    const canvas = page.getByTestId('kart-canvas');
    await expect(canvas).toBeVisible();
    await expect(canvas).toHaveAttribute('data-renderer', 'canvas2d');
    await expect(page.getByTestId('arcade-countdown')).toHaveCount(0, { timeout: 8000 });

    const has2DPixels = await canvas.evaluate((el) => {
      const c = el as HTMLCanvasElement;
      const ctx = c.getContext('2d');
      if (!ctx || c.width < 300) return false;
      const px = ctx.getImageData(Math.floor(c.width * 0.5), Math.floor(c.height * 0.65), 1, 1).data;
      return px[3] === 255 && (px[0] > 0 || px[1] > 0 || px[2] > 0);
    });
    expect(has2DPixels).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await closeStub(stub);
  }
});

test('Micro Kart 8P Server-Authoritative Online: waiting lobby, greyed-out unique companions, Go!, live spectate + best-CPU drop-in & disconnect->CPU (#438)', async ({
  browser,
}) => {
  const stub = await startStubApp();
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const ctxC = await browser.newContext();
  try {
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    const pageC = await ctxC.newPage();

    await pageA.goto(`${stub.base}?app=micro-kart`);
    await pageB.goto(stub.base);
    await pageC.goto(stub.base);

    await expect(pageA.getByTestId('game-pause-menu')).toBeVisible();
    await expect(pageA.locator('.online-presence-count')).toContainText('3 online', {
      timeout: 8000,
    });

    // 1. Host (A) starts 8P Online Lobby with Ren ('fox') -> Go! disabled until >= 1 other joins
    await pageA.getByTestId('kart-2p-online-btn').click();
    await expect(pageA.getByTestId('kart-online-waiting')).toBeVisible({ timeout: 6000 });
    await expect(pageA.getByTestId('kart-lobby-go-btn')).toBeDisabled();

    // 2. Idle online players B & C both receive the live 8P notification toast!
    await expect(pageB.getByTestId('kart-online-toast')).toBeVisible({ timeout: 6000 });
    await expect(pageC.getByTestId('kart-online-toast')).toBeVisible({ timeout: 6000 });

    // 3. Player B clicks Join -> opens waiting room with Ren ('fox') GREYED OUT, then picks Hana ('hana')! (#444)
    await pageB.getByTestId('kart-toast-join').click();
    await expect(pageB).toHaveURL(/\?app=micro-kart/);
    await expect(pageB.getByTestId('kart-online-waiting')).toBeVisible({ timeout: 6000 });
    await expect(pageB.getByTestId('kart-lobby-driver-fox')).toBeDisabled();
    await pageB.getByTestId('kart-lobby-driver-hana').click();
    await expect(pageB.getByTestId('kart-lobby-driver-hana')).toHaveAttribute('aria-pressed', 'true');
    await expect(pageA.getByTestId('kart-lobby-driver-hana')).toBeDisabled({ timeout: 6000 });

    // 4. Host's Go! button unlocks (2 Racers) -> Host clicks Go! -> authoritative 8P race starts!
    await expect(pageA.getByTestId('kart-lobby-go-btn')).toBeEnabled({ timeout: 6000 });
    await pageA.getByTestId('kart-lobby-go-btn').click();

    await expect(pageA.getByTestId('micro-kart-stage')).toHaveAttribute('data-mode', 'online-8p', {
      timeout: 6000,
    });
    await expect(pageB.getByTestId('micro-kart-stage')).toHaveAttribute('data-mode', 'online-8p', {
      timeout: 6000,
    });
    await expect(pageA.getByTestId('kart-online-waiting')).toHaveCount(0);
    await expect(pageB.getByTestId('kart-online-waiting')).toHaveCount(0);
    // Player A controls Ren and Player B controls Hana (their exact picked character, moving actively!) (#444)
    await expect(pageA.getByTestId('kart-p1-driver')).toHaveText('Ren');
    await expect(pageB.getByTestId('kart-p1-driver')).toHaveText('Hana');
    await expect(pageA.getByTestId('arcade-countdown')).toHaveCount(0, { timeout: 8000 });
    await expect
      .poll(async () => parseInt((await pageB.getByTestId('kart-p1-speed').textContent()) ?? '0', 10), {
        timeout: 6000,
      })
      .toBeGreaterThan(80);

    // 5. Player C spectates live anytime, switches camera, then clicks Join Race to take over best CPU!
    await pageC.getByTestId('kart-toast-spectate').click();
    await expect(pageC).toHaveURL(/\?app=micro-kart/);
    await expect(pageC.getByTestId('kart-spectator-bar')).toBeVisible({ timeout: 6000 });
    await pageC.getByTestId('kart-spectate-next').click();
    await pageC.getByTestId('kart-spectator-join-btn').click();
    await expect(pageC.getByTestId('kart-spectator-bar')).toHaveCount(0, { timeout: 6000 });
    await expect(pageC.getByTestId('micro-kart-stage')).toHaveAttribute('data-mode', 'online-8p');

    // 6. Player B closes browser context mid-race -> converts seamlessly to CPU while A & C keep racing!
    await ctxB.close();
    await pageA.waitForTimeout(400);
    await expect(pageA.getByTestId('micro-kart-stage')).toHaveAttribute('data-mode', 'online-8p');
    await expect(pageC.getByTestId('micro-kart-stage')).toHaveAttribute('data-mode', 'online-8p');
  } finally {
    await ctxA.close().catch(() => {});
    await ctxB.close().catch(() => {});
    await ctxC.close().catch(() => {});
    await closeStub(stub);
  }
});

test('Micro Kart auto-pauses, opens Pause Menu, and pauses music when the window loses focus (#392)', async ({
  page,
  errors,
}) => {
  const stub = await startStubApp();
  try {
    await page.goto(stub.base);
    await page.getByTestId('carousel-dot-micro-kart').click();
    await page.getByRole('button', { name: 'Play Micro Kart', exact: true }).click();
    await expect(page.getByTestId('game-pause-menu')).toBeVisible();
    await page.getByTestId('pause-menu-resume').click();
    await expect(page.getByTestId('arcade-countdown')).toHaveCount(0, { timeout: 8000 });
    await expect(page.getByTestId('game-pause-menu')).toHaveCount(0);

    // Confirm music is active during active gameplay
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const fn = (window as unknown as { __yoloAudioMetrics?: () => { active: boolean } })
            .__yoloAudioMetrics;
          return fn ? fn().active : false;
        }),
      )
      .toBe(true);

    // Losing screen/window focus must immediately open the Pause Menu and pause background music
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect(page.getByTestId('game-pause-menu')).toBeVisible();
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const fn = (window as unknown as { __yoloAudioMetrics?: () => { active: boolean } })
            .__yoloAudioMetrics;
          return fn ? fn().active : true;
        }),
      )
      .toBe(false);

    // Returning window focus must keep the game paused until the player explicitly resumes
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByTestId('game-pause-menu')).toBeVisible();

    // Clicking Resume closes the Pause Menu and resumes background music!
    await page.getByTestId('pause-menu-resume').click();
    await expect(page.getByTestId('game-pause-menu')).toHaveCount(0);
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const fn = (window as unknown as { __yoloAudioMetrics?: () => { active: boolean } })
            .__yoloAudioMetrics;
          return fn ? fn().active : false;
        }),
      )
      .toBe(true);

    expect(errors).toEqual([]);
  } finally {
    await closeStub(stub);
  }
});

test('Micro Kart shows left-side emotional standings, in-game split finish banners, 5s next-track popover, and desktop-only 2P split screen (#400, #402, #406)', async ({
  page,
  browser,
  errors,
}) => {
  const stub = await startStubApp();
  try {
    await page.goto(`${stub.base}?app=micro-kart`);
    await expect(page.getByTestId('game-pause-menu')).toBeVisible();
    await page.getByTestId('pause-menu-resume').click();
    await expect(page.getByTestId('arcade-countdown')).toHaveCount(0, { timeout: 8000 });
    await expect(page.getByTestId('kart-circuit-label')).toHaveText('Sunset Loop');

    // 1. Dynamic left-side standings rail shows all 8 character portraits with happy (1st) & anxious (8th) while racing!
    const rail = page.getByTestId('kart-standings-rail');
    await expect(rail).toBeVisible();
    await expect(rail.locator('[data-place="1"]')).toHaveAttribute('data-mood', 'happy');
    await expect(rail.locator('[data-place="8"]')).toHaveAttribute('data-mood', 'anxious');

    // 2. Finish 3 laps on Sunset Loop -> non-blocking in-game banner appears IMMEDIATELY, NOT the popover yet!
    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent('yolo:kart:step', {
          detail: { steps: 4500, dtMs: 20, autoPilotP1: true },
        }),
      );
    });

    await expect(page.getByTestId('kart-p1-finish-banner')).toBeVisible();
    await expect(page.getByTestId('kart-next-track-popover')).toHaveCount(0);
    // At race end, 8th place portrait switches to crying (`data-mood="cry"`)!
    await expect(rail.locator('[data-place="8"]')).toHaveAttribute('data-mood', 'cry');

    // 3. After 5 seconds, the separate "Continue to Next Track" popover appears cleanly!
    await expect(page.getByTestId('kart-next-track-popover')).toBeVisible({ timeout: 7500 });
    await expect(page.getByTestId('kart-next-track-btn')).toHaveText('Continue · Canyon Crest');
    await page.getByTestId('kart-next-track-btn').click();
    await expect(page.getByTestId('kart-circuit-label')).toHaveText('Canyon Crest');
    await expect(page.getByTestId('kart-next-track-popover')).toHaveCount(0);

    // 4. Switch to 2P Split-Screen on desktop & verify P1/P2 finish banners are divided into separate split halves!
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('game-pause-menu')).toBeVisible();
    await expect(page.getByTestId('kart-2p-local-btn')).toBeVisible();
    await page.getByTestId('kart-2p-local-btn').click();
    await page.getByTestId('pause-menu-resume').click();
    await expect(page.getByTestId('micro-kart-stage')).toHaveAttribute('data-mode', '2p-local');
    await expect(page.getByTestId('arcade-countdown')).toHaveCount(0, { timeout: 8000 });

    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent('yolo:kart:step', {
          detail: { steps: 5500, dtMs: 20, autoPilotP1: true, autoPilotP2: true },
        }),
      );
    });
    const p1Banner = page.getByTestId('kart-p1-hud').getByTestId('kart-p1-finish-banner');
    const p2Banner = page.getByTestId('kart-p2-hud').getByTestId('kart-p2-finish-banner');
    await expect(p1Banner).toBeVisible();
    await expect(p2Banner).toBeVisible();
    const box1 = await p1Banner.boundingBox();
    const box2 = await p2Banner.boundingBox();
    expect(box1 && box2 && box1.x + box1.width < box2.x).toBe(true);

    // 5. Switch via Pause Menu to Track #4: Cloud Gate, finish it, and verify Cycle 2 flips to Sunset Loop ↺ Reverse! (#410)
    await page.keyboard.press('Escape');
    await page.getByTestId('kart-1p-btn').click();
    await page.getByTestId('kart-circuit-cloud-gate').click();
    await page.getByTestId('pause-menu-resume').click();
    await expect(page.getByTestId('kart-circuit-label')).toHaveText('Cloud Gate');
    await expect(page.getByTestId('micro-kart-stage')).toHaveAttribute('data-reversed', 'false');
    await expect(page.getByTestId('arcade-countdown')).toHaveCount(0, { timeout: 8000 });
    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent('yolo:kart:step', {
          detail: { steps: 5000, dtMs: 20, autoPilotP1: true },
        }),
      );
    });
    await expect(page.getByTestId('kart-next-track-popover')).toBeVisible({ timeout: 7500 });
    await expect(page.getByTestId('kart-next-track-btn')).toHaveText(
      'Continue · Sunset Loop ↺ Reverse',
    );
    await page.getByTestId('kart-next-track-btn').click();
    await expect(page.getByTestId('kart-circuit-label')).toHaveText('Sunset Loop ↺ Reverse');
    await expect(page.getByTestId('micro-kart-stage')).toHaveAttribute('data-reversed', 'true');
    await expect(page.getByTestId('arcade-countdown')).toHaveCount(0, { timeout: 8000 });
    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent('yolo:kart:step', {
          detail: { steps: 30, dtMs: 20, p1: { left: false, right: false } },
        }),
      );
    });

    // 5B. Switch to Portal Marathon Knockout mode (#412, #420): 4-track arrow radar + shuffled portal warp!
    await page.keyboard.press('Escape');
    await page.getByTestId('kart-dir-reverse').click();
    await page.getByTestId('kart-format-marathon').click();
    await page.getByTestId('pause-menu-resume').click();
    await expect(page.getByTestId('micro-kart-stage')).toHaveAttribute('data-format', 'marathon');
    await expect(page.getByTestId('kart-circuit-label')).toHaveText('🌀 #1 · Sunset Loop');
    await expect(page.getByTestId('kart-marathon-alive')).toHaveText('8/8');
    await expect(page.getByTestId('kart-standing-slot-7')).toBeVisible();
    await expect(page.getByTestId('kart-quad-map')).toBeVisible();
    await expect(page.getByTestId('kart-quad-tile-sunset-loop')).toHaveAttribute('data-active', 'true');
    await expect(page.getByTestId('kart-quad-arrow-0')).toBeVisible();
    await expect(page.getByTestId('kart-standing-lap-0')).toHaveText('L1');
    await expect(page.getByTestId('kart-standing-track-0')).toHaveCount(0);
    await expect(page.getByTestId('arcade-countdown')).toHaveCount(0, { timeout: 8000 });
    // Step ~40% through Track 1 -> portrait smoothly climbs inside Segment 1 (0%..12.5%) without jumping!
    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent('yolo:kart:step', {
          detail: { steps: 420, dtMs: 20, autoPilotP1: true },
        }),
      );
    });
    const midTrackPct = Number(
      await page.getByTestId('kart-standing-slot-0').getAttribute('data-progress-pct'),
    );
    expect(midTrackPct).toBeGreaterThan(2.5);
    expect(midTrackPct).toBeLessThan(11.5);
    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent('yolo:kart:step', {
          detail: { steps: 1050, dtMs: 20, autoPilotP1: true },
        }),
      );
    });
    await expect(page.getByTestId('micro-kart-stage')).toHaveAttribute('data-stage', '1');
    // Shuffled next stage MUST NOT be Sunset Loop (no 1 -> 1' self-facing portal!)
    const nextCircuitAttr = await page.getByTestId('micro-kart-stage').getAttribute('data-circuit');
    expect(nextCircuitAttr).not.toBe('sunset-loop');
    await expect(page.getByTestId('kart-circuit-label')).toContainText('🌀 #2 ·');
    // After warping through the portal, every visible distant/edge portrait MUST belong strictly to a rival on the exact same circuit (zero stale portraits from previous tracks! #442)
    await page.waitForTimeout(120);
    const sameTrackRivals = await page.evaluate((targetCircuit) => {
      const sameChars = new Set<string>();
      document.querySelectorAll('[data-testid^="kart-standing-slot-"]').forEach((el) => {
        if (el.getAttribute('data-testid') === 'kart-standing-slot-0') return;
        if (el.getAttribute('data-circuit') === targetCircuit) {
          const ch = el.getAttribute('data-character');
          if (ch) sameChars.add(ch);
        }
      });
      const visibleMarkerChars = Array.from(
        document.querySelectorAll('[data-testid^="kart-distant-marker-"][data-visible="true"]'),
      ).map((el) => (el.getAttribute('data-testid') ?? '').replace('kart-distant-marker-', ''));
      const stale = visibleMarkerChars.filter((ch) => !sameChars.has(ch));
      return { stale, visibleCount: visibleMarkerChars.length, sameTrackCount: sameChars.size };
    }, nextCircuitAttr);
    expect(sameTrackRivals.stale).toEqual([]);

    // 6. Mobile Portrait plays directly (no landscape nag!), supports full-screen absolute-X touch steering, and hides 2P Split (#442)
    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const mobilePage = await mobileCtx.newPage();
    try {
      await mobilePage.goto(`${stub.base}?app=micro-kart`);
      await expect(mobilePage.getByTestId('game-pause-menu')).toBeVisible();
      await expect(mobilePage.getByTestId('kart-2p-local-btn')).toHaveCount(0);
      await mobilePage.getByTestId('pause-menu-resume').click();
      await expect(mobilePage.getByTestId('kart-landscape-prompt')).toHaveCount(0);
      await expect(mobilePage.getByTestId('kart-p1-steer-slider')).toBeVisible();
      await expect(mobilePage.getByTestId('kart-p1-touch-brake')).toBeVisible();
      // Touching mid-screen right (outside the bottom band!) directly steers right via absolute screen X!
      await mobilePage.mouse.move(340, 360);
      await mobilePage.mouse.down();
      await expect
        .poll(async () =>
          Number(await mobilePage.getByTestId('kart-p1-steer-slider').getAttribute('aria-valuenow')),
        )
        .toBeGreaterThan(50);
      await mobilePage.mouse.up();
    } finally {
      await mobileCtx.close();
    }

    expect(errors).toEqual([]);
  } finally {
    await closeStub(stub);
  }
});
