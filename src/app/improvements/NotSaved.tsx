/**
 * Tells the owner that an answer or a comment is not stored.
 * @returns The alert.
 */
export function NotSaved() {
  return (
    <p role="alert" className="font-bold">
      Not saved. Try again. If that fails too, reload the page: the change may
      already be made.
    </p>
  );
}
