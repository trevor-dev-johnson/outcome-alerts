"use client";

import { Search, X } from "lucide-react";

export function MarketSearchField({
  value,
  onChange,
  id = "market-search",
}: {
  value: string;
  onChange: (value: string) => void;
  id?: string;
}) {
  return (
    <div className="searchbar" role="search">
      <Search className="searchbar-icon" size={16} aria-hidden="true" />
      <label className="sr-only" htmlFor={id}>Search markets</label>
      <input
        id={id}
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Search markets..."
        aria-label="Search markets"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="search"
      />
      {value.length > 0 && (
        <button
          className="searchbar-clear"
          type="button"
          onClick={() => onChange("")}
          aria-label="Clear market search"
        >
          <X size={16} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
