// String operations only, no node:path, so the pure API and bugfix modules can import this.

function normalise(path: string): string {
  return path.replace(/\\/g, '/');
}

/**
 * The Spec_Name of a requirements file: the folder path between the last `.kiro/specs/` and the
 * file name, such as `demo-shop` or `a/b`. A path with no `.kiro/specs/` segment gives the name of
 * the folder holding the file. Undefined only when the file has no parent folder name.
 */
export function specNameOf(filePath: string): string | undefined {
  const dirs = normalise(filePath).split('/').slice(0, -1);
  for (let i = dirs.length - 2; i >= 0; i--) {
    if (dirs[i] === '.kiro' && dirs[i + 1] === 'specs') {
      const name = dirs.slice(i + 2).filter((s) => s !== '').join('/');
      if (name !== '') return name;
      break;
    }
  }
  const parent = dirs.at(-1);
  return parent === undefined || parent === '' || parent === '.' || parent === '..' ? undefined : parent;
}

function isAbsolute(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:\//.test(path);
}

/**
 * The Spec_Path as shown: relative to `cwd` with `/` separators when the file lies inside `cwd`,
 * and the path as recorded otherwise. Keeps a developer's home path out of shared output.
 */
export function displaySpecPath(filePath: string, cwd: string): string {
  const path = normalise(filePath);
  if (!isAbsolute(path)) {
    const relative = path.replace(/^(\.\/)+/, '');
    const escapes = relative.split('/').includes('..');
    return escapes || relative === '' ? filePath : relative;
  }
  const base = normalise(cwd).replace(/\/+$/, '');
  if (base !== '' && path.startsWith(base + '/')) {
    const relative = path.slice(base.length + 1);
    if (relative !== '' && !relative.split('/').includes('..')) return relative;
  }
  return filePath;
}
