interface TextChangeProps {
  /** The full path of the file the words are in. */
  file?: string;
  oldText?: string;
  /** Absent when the words do not change. */
  newText?: string;
}

/**
 * The words of a file as they were, above the ones that take their place.
 * @param props - The file and both texts.
 * @returns The file and one or two blocks.
 */
export function TextChange({ file, oldText, newText }: TextChangeProps) {
  const text = "whitespace-pre-wrap border-l-4 bg-bg-dark p-8 wrap-anywhere";
  return (
    <div className="flex flex-col gap-4">
      {file && (
        <p className="text-xs text-text-muted wrap-anywhere">File: {file}</p>
      )}
      <p className="text-xs text-text-muted">Old words</p>
      <p className={`${text} border-danger`}>{oldText}</p>
      {newText !== undefined && (
        <>
          <p className="text-xs text-text-muted">New words</p>
          <p className={`${text} border-status-success`}>
            {newText || "None: the old words are taken out."}
          </p>
        </>
      )}
    </div>
  );
}
