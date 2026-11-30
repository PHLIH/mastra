import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import getPort from 'get-port';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { activeProcesses, cleanupAllProcesses, killOrphanedDevServer } from './helpers';

/**
 * npm links a `file:` dependency to its real directory, outside the app. A TypeScript package developed next to the
 * app resolves its own dependencies from its own node_modules, which the app's node_modules doesn't have (#19380).
 */
const mastraIndex = (bundler: string) => `import { Mastra } from '@mastra/core/mastra';
import { registerApiRoute } from '@mastra/core/server';
import { greet } from 'linked-ts-lib';

export const mastra = new Mastra({
  server: {
    apiRoutes: [registerApiRoute('/linked', { method: 'GET', handler: async c => c.json({ value: greet('mastra') }) })],
  },
  bundler: ${bundler},
});
`;

async function startDev(app: string, port: number) {
  const controller = new AbortController();
  const proc = execa('mastra', ['dev'], {
    cwd: app,
    preferLocal: true,
    cancelSignal: controller.signal,
    gracefulCancel: true,
    env: { MASTRA_PORT: port.toString() },
  });
  activeProcesses.push({ controller, proc });

  await new Promise<void>((resolve, reject) => {
    proc.stderr?.on('data', data => {
      const errMsg = data?.toString();
      if (errMsg?.includes('punycode') || errMsg?.includes('falling back to an in-memory store')) {
        return;
      }
      reject(new Error('failed to start dev: ' + errMsg));
    });
    proc.stdout?.on('data', data => {
      if (data?.toString()?.includes(`http://localhost:${port}`)) {
        resolve();
      }
    });
    proc.catch(reject);
  });

  return async () => {
    controller.abort();
    await Promise.race([proc.catch(() => {}), new Promise(resolve => setTimeout(resolve, 5_000))]);
    await killOrphanedDevServer(app);
  };
}

describe('transpilePackages with an npm-linked package', () => {
  let root: string;
  let app: string;
  let lib: string;

  afterAll(async () => {
    await cleanupAllProcesses();
    if (root) {
      await rm(root, { recursive: true, force: true });
    }
  });

  it(
    'compiles a linked TypeScript package whose own dependencies are not installed in the app',
    async () => {
      root = await mkdtemp(join(tmpdir(), 'mastra-npm-transpile-'));
      app = join(root, 'app');
      lib = join(root, 'linked-ts-lib');
      const registry = inject('registry');
      const tag = inject('tag');
      const env = { ...process.env, npm_config_registry: registry };

      await mkdir(join(app, 'src', 'mastra'), { recursive: true });
      await mkdir(join(lib, 'src'), { recursive: true });
      // The library's own dependency, installed only in the library (like a sibling checkout after `npm install`)
      await mkdir(join(lib, 'node_modules', 'private-dep'), { recursive: true });

      await writeFile(
        join(lib, 'package.json'),
        JSON.stringify({ name: 'linked-ts-lib', version: '1.0.0', type: 'module', main: './src/index.ts' }),
      );
      await writeFile(
        join(lib, 'src', 'index.ts'),
        `import { suffix } from 'private-dep';
import { shout } from './shout.ts';

export const greet = (name: string): string => shout(\`hello \${name}\`) + suffix;
`,
      );
      await writeFile(
        join(lib, 'src', 'shout.ts'),
        'export const shout = (value: string): string => value.toUpperCase();\n',
      );
      await writeFile(
        join(lib, 'node_modules', 'private-dep', 'package.json'),
        JSON.stringify({ name: 'private-dep', version: '1.0.0', type: 'module', exports: './index.js' }),
      );
      await writeFile(join(lib, 'node_modules', 'private-dep', 'index.js'), "export const suffix = ' from a link';\n");

      await writeFile(join(app, '.npmrc'), `registry=${registry}\n`);
      await writeFile(
        join(app, 'package.json'),
        JSON.stringify({
          name: 'npm-transpile-app',
          version: '1.0.0',
          private: true,
          type: 'module',
          dependencies: { '@mastra/core': tag, 'linked-ts-lib': 'file:../linked-ts-lib' },
          devDependencies: { mastra: tag },
        }),
      );
      await writeFile(join(app, 'src', 'mastra', 'index.ts'), mastraIndex(`{ transpilePackages: ['linked-ts-lib'] }`));

      await execa('npm', ['install', '--no-audit', '--no-fund'], { cwd: app, env });

      const expected = { value: 'HELLO MASTRA from a link' };

      // mastra build, default externals
      await execa('mastra', ['build'], { cwd: app, preferLocal: true, env });
      const port = await getPort();
      const controller = new AbortController();
      const server = execa('node', ['index.mjs'], {
        cwd: join(app, '.mastra', 'output'),
        cancelSignal: controller.signal,
        gracefulCancel: true,
        env: { MASTRA_PORT: port.toString() },
      });
      activeProcesses.push({ controller, proc: server });
      try {
        await new Promise<void>((resolve, reject) => {
          server.stdout?.on('data', data => {
            if (data?.toString()?.includes(`http://localhost:${port}`)) {
              resolve();
            }
          });
          server.catch(reject);
        });
        const res = await fetch(`http://localhost:${port}/linked`);
        expect(res.status, 'mastra build could not load the linked package').toBe(200);
        await expect(res.json()).resolves.toEqual(expected);
      } finally {
        controller.abort();
        await Promise.race([server.catch(() => {}), new Promise(resolve => setTimeout(resolve, 5_000))]);
      }

      // mastra dev
      const devPort = await getPort();
      const stopDev = await startDev(app, devPort);
      try {
        const res = await fetch(`http://localhost:${devPort}/linked`);
        expect(res.status, 'mastra dev could not load the linked package').toBe(200);
        await expect(res.json()).resolves.toEqual(expected);
      } finally {
        await stopDev();
      }
    },
    10 * 60 * 1000,
  );

  it(
    'keeps a package listed in both externals and transpilePackages external in mastra dev',
    async () => {
      await rm(join(lib, 'node_modules', '.cache'), { recursive: true, force: true });
      await writeFile(
        join(app, 'src', 'mastra', 'index.ts'),
        mastraIndex(`{ externals: ['linked-ts-lib'], transpilePackages: ['linked-ts-lib'] }`),
      );

      const devPort = await getPort();
      const stopDev = await startDev(app, devPort);
      try {
        // Node loads the linked package's TypeScript itself, since its real path is outside node_modules
        const res = await fetch(`http://localhost:${devPort}/linked`);
        expect(res.status).toBe(200);
        await expect(res.json()).resolves.toEqual({ value: 'HELLO MASTRA from a link' });

        const devEntry = await readFile(join(app, '.mastra', 'output', 'index.mjs'), 'utf-8');
        expect(devEntry, 'mastra dev transpiled a package listed in externals').toContain("from 'linked-ts-lib'");
        await expect(readFile(join(lib, 'node_modules', '.cache', 'linked-ts-lib.mjs'))).rejects.toThrow();
      } finally {
        await stopDev();
      }
    },
    10 * 60 * 1000,
  );
});
