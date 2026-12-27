import { COUNTRIES } from "@/lib/countries";

/** The options of a country list: Nigeria first, then every other country by name. */
export function CountryOptions({ saved = "" }: { saved?: string }) {
  return (
    <>
      <option value="NG">Nigeria</option>
      {Object.entries(COUNTRIES).map(([code, name]) =>
        code === "NG" ? null : (
          <option key={code} value={code}>
            {name}
          </option>
        ),
      )}
      {/* A saved code that is no country's stays as it is. */}
      {saved && !COUNTRIES[saved] ? <option value={saved}>{saved}</option> : null}
    </>
  );
}
