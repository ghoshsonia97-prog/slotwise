"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

interface DirectorySearchBarProps {
  initialQuery: string;
  selectedCategorySlug: string;
}

export function DirectorySearchBar({
  initialQuery,
  selectedCategorySlug,
}: DirectorySearchBarProps) {
  const router = useRouter();
  const [prevInitialQuery, setPrevInitialQuery] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery);

  if (prevInitialQuery !== initialQuery) {
    setPrevInitialQuery(initialQuery);
    setQuery(initialQuery);
  }

  function navigateWithQuery(nextQuery: string, nextCategory: string) {
    const params = new URLSearchParams();
    if (nextQuery.trim()) params.set("q", nextQuery.trim());
    if (nextCategory) params.set("category", nextCategory);
    const qs = params.toString();
    router.push(qs ? `/?${qs}#directory` : "/#directory");
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    navigateWithQuery(query, selectedCategorySlug);
  }

  function handleClear() {
    setQuery("");
    navigateWithQuery("", selectedCategorySlug);
  }

  return (
    <search>
      <form
        onSubmit={handleSubmit}
        className="flex flex-col gap-2 sm:flex-row sm:items-center"
        aria-label="Search verified businesses"
      >
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <label htmlFor="directory-search-input" className="sr-only">
            Search businesses by name, service area, or city
          </label>
          <Input
            id="directory-search-input"
            type="text"
            inputMode="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by business name, city, or description..."
            className="h-10 pl-9 pr-9"
          />
          {query && (
            <button
              type="button"
              onClick={handleClear}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <Button type="submit" className="h-10 px-5">
          Search
        </Button>
      </form>
    </search>
  );
}
