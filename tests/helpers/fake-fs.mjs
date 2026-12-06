// SPDX-License-Identifier: GPL-3.0-or-later
// In-memory stand-in for the ps5-react FileSystem object (the framework's runtime/js/native.js).
// Same signatures, return shapes and error text as the real one: every failure throws
// Error("fs.<call> <path>: <reason>"), rename throws Error("fs.rename <from> -> <to>: <reason>").
//
// Extras for tests:
//   fs.calls                      every call in order: {op, path, ...args}
//                                 (writeFile adds text and sync, mkdir adds recursive, rename adds to)
//   fs.failOn(op, path, reason)   make that op throw for that path until clearFailures()
//                                 (rename matches either side; exists reports as fs.stat, like the real one)
//   fs.clearFailures()

const ENOENT = 'No such file or directory';
const ENOTDIR = 'Not a directory';
const EISDIR = 'Is a directory';
const EEXIST = 'File exists';
const ENOTEMPTY = 'Directory not empty';

const norm = p => (p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p);
const parentOf = p => p.slice(0, p.lastIndexOf('/')) || '/';
const baseOf = p => p.slice(p.lastIndexOf('/') + 1) || p;

export function createFakeFs(initialFiles = {}) {
  const files = new Map(); // path → text
  const dirs = new Set(['/']);
  const calls = [];
  const failures = [];

  const addDirs = p => {
    for (let d = p; !dirs.has(d); d = parentOf(d)) dirs.add(d);
  };
  for (const [path, text] of Object.entries(initialFiles)) {
    files.set(norm(path), String(text));
    addDirs(parentOf(norm(path)));
  }

  const error = (call, path, reason) => new Error(`fs.${call} ${path}: ${reason}`);
  const begin = (op, path, args = {}, call = op) => {
    calls.push({op, path, ...args});
    const hit = failures.find(f => f.op === op && (f.path === path || f.path === args.to));
    if (hit) throw error(call, args.to === undefined ? path : `${path} -> ${args.to}`, hit.reason);
  };
  const entry = path =>
    dirs.has(path)
      ? {name: baseOf(path), isDirectory: true, isFile: false, size: 0, modified: 0}
      : {name: baseOf(path), isDirectory: false, isFile: true, size: Buffer.byteLength(files.get(path)), modified: 0};
  const lookup = path => (dirs.has(path) || files.has(path) ? entry(path) : null);
  const children = path => [...dirs, ...files.keys()].filter(p => p !== '/' && parentOf(p) === path);
  // The reason a new entry cannot be created at path, or null.
  const parentProblem = path => {
    const parent = parentOf(path);
    if (files.has(parent)) return ENOTDIR;
    return dirs.has(parent) ? null : ENOENT;
  };

  return {
    calls,

    failOn(op, path, reason = 'Input/output error') {
      failures.push({op, path: norm(path), reason});
    },

    clearFailures() {
      failures.length = 0;
    },

    readDir(p) {
      const path = norm(p);
      begin('readDir', path);
      if (files.has(path)) throw error('readDir', path, ENOTDIR);
      if (!dirs.has(path)) throw error('readDir', path, ENOENT);
      return children(path).map(entry);
    },

    stat(p) {
      const path = norm(p);
      begin('stat', path);
      return lookup(path);
    },

    exists(p) {
      const path = norm(p);
      begin('exists', path, {}, 'stat');
      return lookup(path) !== null;
    },

    readFile(p) {
      const path = norm(p);
      begin('readFile', path);
      if (dirs.has(path)) throw error('readFile', path, EISDIR);
      if (!files.has(path)) throw error('readFile', path, ENOENT);
      return files.get(path);
    },

    writeFile(p, text, {sync = false} = {}) {
      const path = norm(p);
      begin('writeFile', path, {text: String(text), sync: !!sync});
      if (dirs.has(path)) throw error('writeFile', path, EISDIR);
      const problem = parentProblem(path);
      if (problem) throw error('writeFile', path, problem);
      files.set(path, String(text));
    },

    rename(fromPath, toPath) {
      const from = norm(fromPath);
      const to = norm(toPath);
      begin('rename', from, {to});
      const fail = reason => error('rename', `${from} -> ${to}`, reason);
      if (!files.has(from) && !dirs.has(from)) throw fail(ENOENT);
      const problem = parentProblem(to);
      if (problem) throw fail(problem);
      if (from === to) return;
      if (files.has(from)) {
        if (dirs.has(to)) throw fail(EISDIR);
        files.set(to, files.get(from));
        files.delete(from);
        return;
      }
      if (files.has(to)) throw fail(ENOTDIR);
      if (dirs.has(to) && children(to).length) throw fail(ENOTEMPTY);
      const moved = p => to + p.slice(from.length);
      const inside = p => p === from || p.startsWith(`${from}/`);
      for (const d of [...dirs].filter(inside)) {
        dirs.delete(d);
        dirs.add(moved(d));
      }
      for (const [f, text] of [...files].filter(([f]) => inside(f))) {
        files.delete(f);
        files.set(moved(f), text);
      }
    },

    mkdir(p, {recursive = false} = {}) {
      const path = norm(p);
      begin('mkdir', path, {recursive: !!recursive});
      if (recursive) {
        for (let d = path; d !== '/'; d = parentOf(d)) {
          if (files.has(d)) throw error('mkdir', path, ENOTDIR);
        }
        addDirs(path);
        return;
      }
      if (dirs.has(path) || files.has(path)) throw error('mkdir', path, EEXIST);
      const problem = parentProblem(path);
      if (problem) throw error('mkdir', path, problem);
      dirs.add(path);
    },

    remove(p) {
      const path = norm(p);
      begin('remove', path);
      if (files.delete(path)) return;
      if (!dirs.has(path)) throw error('remove', path, ENOENT);
      if (children(path).length) throw error('remove', path, ENOTEMPTY);
      dirs.delete(path);
    },
  };
}
