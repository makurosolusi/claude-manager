/** The admin token lives in sessionStorage only: gone when the tab closes, nowhere longer-lived. */
export const TOKEN_KEY = "feedback-admin-token";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const loadToken = (store: Store = sessionStorage): string | null => store.getItem(TOKEN_KEY);
export const saveToken = (token: string, store: Store = sessionStorage): void => store.setItem(TOKEN_KEY, token);
export const clearToken = (store: Store = sessionStorage): void => store.removeItem(TOKEN_KEY);
