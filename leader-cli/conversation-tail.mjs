import { closeSync, fstatSync, openSync, readSync } from "node:fs";

/**
 * The entries in the last part of a conversation file, oldest first.
 * @param {string} file - The conversation file.
 * @param {number} length - How many bytes of its end are read.
 * @returns {object[]} The entries; an empty list when the file cannot be read.
 */
export function readTail(file, length) {
  let fd;
  try {
    fd = openSync(file, "r");
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - length);
    const bytes = Buffer.alloc(size - start);
    readSync(fd, bytes, 0, bytes.length, start);
    const lines = bytes.toString("utf8").split("\n");
    // Unless the read began at the file's start, its first line may be cut.
    return (start === 0 ? lines : lines.slice(1)).flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
