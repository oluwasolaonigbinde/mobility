/** The form's title line and its one block. */
export default function Loading() {
  return (
    <div role="status" aria-label="Loading">
      <div className="staff-skeleton mb-8 h-9 w-56" />
      <div className="staff-skeleton h-96 max-w-2xl" />
    </div>
  );
}
