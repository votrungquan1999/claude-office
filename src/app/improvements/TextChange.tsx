interface TextChangeProps {
  /** The full path of the file the words are in. */
  file?: string;
  /** Where the change must be made when no file holds it. */
  where?: string;
  /** Absent when no file holds it. */
  oldText?: string;
  /** Absent when the words do not change. */
  newText?: string;
}

/**
 * The words as they are, above the ones that take their place.
 * @param props - The place and both texts.
 * @returns The place and one or two blocks.
 */
export function TextChange({ file, where, oldText, newText }: TextChangeProps) {
  const text = "whitespace-pre-wrap border-l-4 bg-bg-dark p-8 wrap-anywhere";
  return (
    <div className="flex flex-col gap-4">
      {(file || where) && (
        <p className="text-xs text-text-muted wrap-anywhere">
          {file ? `File: ${file}` : `Where: ${where}`}
        </p>
      )}
      {oldText && (
        <>
          <p className="text-xs text-text-muted">Old words</p>
          <p className={`${text} border-danger`}>{oldText}</p>
        </>
      )}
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
