/**
 * A log line that cannot be written is dropped, and the plugin runs on.
 *
 * The SDK writes logs/<uuid>.0.log through one FileTarget that it builds
 * while its module loads. Building it moves the older logs up one number,
 * and every line opens the file again. Neither step catches anything, so a
 * backup or a viewer holding the file, a read-only file or a full disk ended
 * the plugin: at the start before it ever registered, later at the next line
 * (the SDK logs an uncaught exception too, and that line threw as well).
 *
 * The SDK offers no hook this early, so the two methods are wrapped on the
 * class, and src/plugin.ts imports this module before the SDK. A failed line
 * is gone; the next one is simply tried. A failed rotation leaves the logs
 * where they are, and the plugin writes on in the current file. Only errors
 * the file system raised are dropped: everything else is thrown as before.
 */
import type { LogEntry } from "@elgato/utils/logging";
import { FileTarget } from "@elgato/utils/logging/file-target.js";

/** Node names the failed call (open, write, rename, unlink, mkdir) on every
 * file system error, and on nothing else that can be thrown here. */
function dropFileSystemError(err: unknown): void {
	if (!(err instanceof Error) || typeof (err as NodeJS.ErrnoException).syscall !== "string") throw err;
}

// reIndex is the rotation: private in the SDK's types, a method like any
// other at run time. It is wrapped on its own because write() also calls it,
// at 50 MB, and has to count from zero again after it failed; otherwise every
// later line would try the whole rotation again.
const target = FileTarget.prototype as unknown as { write(entry: LogEntry): void; reIndex(): void };
const { write, reIndex } = target;
target.write = function (entry) {
	try {
		write.call(this, entry);
	} catch (err) {
		dropFileSystemError(err);
	}
};
target.reIndex = function () {
	try {
		reIndex.call(this);
	} catch (err) {
		dropFileSystemError(err);
	}
};
