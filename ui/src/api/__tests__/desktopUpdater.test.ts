import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  type DesktopUpdateProgress,
  desktopUpdateCheck,
  desktopUpdateCheckDetailed,
  desktopUpdateInstall,
  pickInstallerAsset,
} from '../client';

const originalWindow = (globalThis as Record<string, unknown>).window;

afterEach(() => {
  if (originalWindow === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = originalWindow;
  }
});

// Asset names of the v0.8.2 release, as GET /api/check-update returns them.
const ASSETS = [
  'HaloSight-0.8.2-1.x86_64.rpm',
  'HaloSight_0.8.2_aarch64.dmg',
  'HaloSight_0.8.2_amd64.AppImage',
  'HaloSight_0.8.2_amd64.deb',
  'HaloSight_0.8.2_x64-setup.exe',
  'HaloSight_0.8.2_x64.dmg',
  'HaloSight_0.8.2_x64_en-US.msi',
  'HaloSight_aarch64.app.tar.gz',
  'HaloSight_x64.app.tar.gz',
].map((name) => ({ name, url: `https://example.test/${name}` }));

function mockTauriWindow(invoke: (cmd: string) => Promise<unknown>): void {
  (globalThis as Record<string, unknown>).window = {
    location: { protocol: 'tauri:', hostname: 'localhost' },
    __TAURI__: { core: { invoke } },
  };
}

describe('desktop updater', () => {
  it('pickInstallerAsset matches the installer to OS and CPU', () => {
    const pick = (os: string, arch: string) => pickInstallerAsset(ASSETS, os, arch)?.name;
    assert.equal(pick('macos', 'aarch64'), 'HaloSight_0.8.2_aarch64.dmg');
    assert.equal(pick('macos', 'x86_64'), 'HaloSight_0.8.2_x64.dmg');
    assert.equal(pick('windows', 'x86_64'), 'HaloSight_0.8.2_x64-setup.exe');
    assert.equal(pick('linux', 'x86_64'), 'HaloSight_0.8.2_amd64.AppImage');
    assert.equal(pick('linux', 'aarch64'), undefined);
    assert.equal(pick('freebsd', 'x86_64'), undefined);
    assert.equal(pickInstallerAsset(ASSETS, 'macos', 'aarch64')?.url, 'https://example.test/HaloSight_0.8.2_aarch64.dmg');

    // Linux fallback order: .AppImage -> .deb -> .rpm (supporting amd64/x86_64 and arm64/aarch64)
    const debAndRpmOnly = ASSETS.filter((a) => !a.name.endsWith('.AppImage'));
    assert.equal(pickInstallerAsset(debAndRpmOnly, 'linux', 'x86_64')?.name, 'HaloSight_0.8.2_amd64.deb');
    const rpmOnly = debAndRpmOnly.filter((a) => !a.name.endsWith('.deb'));
    assert.equal(pickInstallerAsset(rpmOnly, 'linux', 'x86_64')?.name, 'HaloSight-0.8.2-1.x86_64.rpm');

    const linuxArmAssets = [
      { name: 'HaloSight_0.8.2_arm64.deb', url: 'https://example.test/arm64.deb' },
      { name: 'HaloSight-0.8.2-1.aarch64.rpm', url: 'https://example.test/aarch64.rpm' },
    ];
    assert.equal(pickInstallerAsset(linuxArmAssets, 'linux', 'aarch64')?.name, 'HaloSight_0.8.2_arm64.deb');
    assert.equal(
      pickInstallerAsset([linuxArmAssets[1]], 'linux', 'aarch64')?.name,
      'HaloSight-0.8.2-1.aarch64.rpm',
    );
  });

  it('is a no-op outside the desktop app', async () => {
    delete (globalThis as Record<string, unknown>).window;
    assert.equal(await desktopUpdateCheck(), null);
    assert.deepEqual(await desktopUpdateCheckDetailed(), { status: null, error: null });
    await assert.rejects(desktopUpdateInstall());
  });

  it('calls the host updater commands inside the desktop app', async () => {
    const calls: string[] = [];
    mockTauriWindow(async (cmd) => {
      calls.push(cmd);
      if (cmd === 'desktop_update_check') {
        return { enabled: true, available: true, version: '0.8.3', notes: 'Signed notes' };
      }
      return null;
    });
    assert.deepEqual(await desktopUpdateCheck(), {
      enabled: true,
      available: true,
      version: '0.8.3',
      notes: 'Signed notes',
    });
    assert.deepEqual(await desktopUpdateCheckDetailed(), {
      status: { enabled: true, available: true, version: '0.8.3', notes: 'Signed notes' },
      error: null,
    });
    await desktopUpdateInstall();
    assert.deepEqual(calls, ['desktop_update_check', 'desktop_update_check', 'desktop_update_install']);
  });

  it('falls back to download links when the host check fails, surfaces error detail, and surfaces install errors', async () => {
    mockTauriWindow(async (cmd) => {
      throw `${cmd}: signature verification failed`;
    });
    assert.equal(await desktopUpdateCheck(), null);
    assert.deepEqual(await desktopUpdateCheckDetailed(), {
      status: null,
      error: 'desktop_update_check: signature verification failed',
    });
    await assert.rejects(desktopUpdateInstall(), /signature verification failed/);
  });

  it('desktopUpdateInstall forwards expectedVersion, emits progress events, and always unlistens', async () => {
    const invokedArgs: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    let unlistenCalls = 0;
    let progressHandler: ((ev: { payload?: DesktopUpdateProgress }) => void) | null = null;
    const received: DesktopUpdateProgress[] = [];

    (globalThis as Record<string, unknown>).window = {
      location: { protocol: 'tauri:', hostname: 'localhost' },
      __TAURI__: {
        core: {
          invoke: async (cmd: string, args?: Record<string, unknown>) => {
            invokedArgs.push({ cmd, args });
            progressHandler?.({
              payload: { stage: 'downloading', downloaded_bytes: 512, total_bytes: 1024 },
            });
            progressHandler?.({
              payload: { stage: 'installing', downloaded_bytes: 1024, total_bytes: null },
            });
            return null;
          },
        },
        event: {
          listen: async (
            eventName: string,
            handler: (ev: { payload?: DesktopUpdateProgress }) => void,
          ) => {
            assert.equal(eventName, 'cgs-update-progress');
            progressHandler = handler;
            return () => {
              unlistenCalls += 1;
            };
          },
        },
      },
    };

    await desktopUpdateInstall('0.8.3', (p) => received.push(p));
    assert.deepEqual(invokedArgs, [
      { cmd: 'desktop_update_install', args: { expectedVersion: '0.8.3' } },
    ]);
    assert.equal(received.length, 2);
    assert.equal(received[0].stage, 'downloading');
    assert.equal(received[1].stage, 'installing');
    assert.equal(unlistenCalls, 1);
  });
});
