import { useState, type FormEvent } from "react";

/**
 * What a form's last answer still says. A field's message goes once that field changes, and the
 * form's own once anything does; `onChange` goes on the form.
 */
export function useStandingAnswer(answer: unknown) {
  const [edited, setEdited] = useState<{ answer: unknown; fields: string[] }>({
    answer,
    fields: [],
  });
  const fields = edited.answer === answer ? edited.fields : [];
  return {
    said: (message: string | undefined, field?: string) =>
      (field ? fields.includes(field) : fields.length) ? undefined : message,
    onChange: (event: FormEvent<HTMLFormElement>) => {
      const { name } = event.target as HTMLInputElement;
      if (!fields.includes(name)) setEdited({ answer, fields: [...fields, name] });
    },
  };
}
