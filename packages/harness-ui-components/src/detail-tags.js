/** A session's `detail` ("github-actions · chealt/pi") as its tags. */
const detailTags = (detail) =>
  typeof detail === "string"
    ? detail
        .split(" · ")
        .map((part) => part.trim())
        .filter(Boolean)
    : [];

export { detailTags };
