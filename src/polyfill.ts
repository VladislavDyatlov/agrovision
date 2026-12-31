import { Hook } from 'require-in-the-middle';

// ⬇️ new Hook, а не Hook
new Hook(['util'], (exports: any) => {
  if (typeof exports.isNullOrUndefined !== 'function') {
    exports.isNullOrUndefined = (v: unknown) => v === null || v === undefined;
  }
  if (typeof exports.isArray !== 'function') {
    exports.isArray = Array.isArray;
  }
  if (typeof exports.isDate !== 'function') {
    exports.isDate = (v: unknown) => v instanceof Date;
  }
  if (typeof exports.isRegExp !== 'function') {
    exports.isRegExp = (v: unknown) => v instanceof RegExp;
  }
  if (typeof exports.isError !== 'function') {
    exports.isError = (v: unknown) => v instanceof Error;
  }
  return exports;
});