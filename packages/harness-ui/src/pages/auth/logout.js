import { clearSession } from "../../lib/account.js";

/** Sign out: forget the session on this origin. */
const POST = ({ cookies, redirect }) => {
  clearSession(cookies);
  return redirect("/login", 303);
};

export { POST };
