import nock from "nock";
import { randomUUID, randomBytes } from "crypto";
import { pathToRegexp, match } from "path-to-regexp";

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89abcd][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Mirrors the signed headers Tool-API returns for external-files uploads; GCS rejects uploads without them
const EXTERNAL_FILES_UPLOAD_HEADERS = { "x-goog-content-length-range": "0,209715200" };
const EXTERNAL_FILES_ALLOWED_CONTENT_TYPES = [ "audio/mpeg", "application/pdf", "video/mp4", "image/jpeg", "image/png" ];

const routes = {
  externalFilesGetSignedUploadUrl: buildRoute("/external-files/get-signed-upload-url", { get: getSignedUploadUrl }),
  internalFilesGetSignedUploadUrl: buildRoute("/internal-files/get-signed-upload-url", { get: getSignedUploadUrl }),
  userSettings: buildRoute("/user-setting/:userId/:type/:key", {
    get: getUserSetting,
    put: putUserSetting,
    delete: deleteUserSetting,
  }),
  list: buildRoute("{/:type}/all", { get: list }),
  slugs: buildRoute("/slugs", { get: slugsList }),
  slugsByValues: buildRoute("/slugs/byValues", { post: filterSlugsByValues }),
  getSlug: buildRoute("/slug/:id", { get: getSlug, delete: deleteSlug }),
  getSlugByValue: buildRoute("/slug/byValue/:id", { get: filterSlugsByValue }),
  postSlug: buildRoute("/slug", { post: requestSlug }),
  autocomplete: buildRoute("/:type/autocomplete", { get: autocomplete }),
  workingCopy: buildRoute("/:type/:id/working-copy", {
    get: getWorkingCopy,
    put: putWorkingCopy,
    delete: deleteWorkingCopy,
  }),
  versions: buildRoute("/:type/:id/versions", { get: getVersions }),
  getVersion: buildRoute("/:type/:id/versions/:version", { get: getVersion }),
  referencedBy: buildRoute("/:type/:id/referenced-by", { get: getReferencedBy }),
  search: buildRoute("/search", { post: search }),
  types: buildRoute("/types", { get: getTypes }),
  singleContent: buildRoute("/:type/:id", {
    get: getContent,
    put: putContent,
    delete: deleteContent,
  }),
};

let types;
let contentByType;
let workingCopiesByType = {};
let userSettings;
let slugs = [];
let versionsMeta = {};
let versions = {};
let referencedBy = {};
let baseUrl;
let interceptor = () => {};

function buildRoute(route, handlers) {
  return {
    route,
    regexp: pathToRegexp(route).regexp,
    match: match(route),
    handlers,
  };
}

export function init(url, pubSubListenerArg) {
  initNock(url);
  initPubsub(pubSubListenerArg);
  resetContent();
}

let pubSubListener = null;
export function initPubsub(listener) {
  pubSubListener = listener;
}

let routeInterceptors = [];

// Sets nock listeners and basic types (channel, publishingGroup, tag and article).
// The routes are optional, so nock.isDone() and nock.pendingMocks() don't report
// them. Calling it again replaces the routes from the previous call, also after
// nock.cleanAll() has removed them.
export function initNock(url) {
  routeInterceptors.forEach((routeInterceptor) => nock.removeInterceptor(routeInterceptor));
  routeInterceptors = [];

  baseUrl = url;
  const scope = nock(url).persist();

  Object.keys(routes).forEach((route) => {
    const routeConfig = routes[route];

    Object.keys(routeConfig.handlers).forEach((verb) => {
      const handler = routeConfig.handlers[verb];

      const routeInterceptor = scope[verb](routeConfig.regexp)
        .query(true)
        .optionally();
      routeInterceptor.reply(interceptable(handler, routeConfig));
      routeInterceptors.push(routeInterceptor);
    });
  });
}

export function intercept(interceptFn) {
  interceptor = interceptFn || (() => { });
}

// Resets content and initializes basic types
export function resetContent() {
  initBasetypes();
  slugs = [];
  interceptor = () => { };
  versionsMeta = {};
  versions = {};
  referencedBy = {};
  userSettings = {};
}

// Removes all base types (needed for a few very generic tests)
export function clearBaseTypes() {
  types = {};
  workingCopiesByType = {};
  contentByType = {};
}

export function addWorkingCopy(type, id, content) {
  if (!workingCopiesByType[type]) {
    workingCopiesByType[type] = {};
  }
  workingCopiesByType[type][id] = { created: new Date().toISOString(), updated: new Date().toISOString(), ...content };
}

export async function addContent(type, id, content, skipEvents) {
  const existing = contentByType[type]?.[id];
  if (!contentByType[type]) {
    contentByType[type] = {};
  }
  contentByType[type][id] = { created: new Date().toISOString(), updated: new Date().toISOString(), ...content, sequenceNumber: 1 };
  if (types[type]?.versioned) {
    storeVersion(type, id, { ...contentByType[type][id], updated: new Date().toISOString() });
  }
  let visibleOnContent = [];
  if (type === "article") {
    addReferencingContent(type, id, findReferencingArticles(id));
    visibleOnContent = computeVisibleOnContent(type, id, content, existing);
  }
  if (!skipEvents) await sendEvent(type, id, "published", visibleOnContent);
}

export async function removeContent(type, id) {
  delete contentByType[type][id];
  await sendEvent(type, id, "unpublished");
}

export async function addSlug(slug) {
  const { valueType, value: id, publishTime } = slug;
  const type = valueType || "article";

  if (!publishTime) {
    slug.publishTime = new Date().toISOString();
  } else if (publishTime instanceof Date) {
    slug.publishTime = publishTime.toISOString();
  }

  slugs.push(slug);

  const valueContent = contentByType[type][id];
  if (shouldSendPublishingEventMessage(types[type], valueContent)) {
    await sendEvent(type, id, "published");
  }
}

export function removeSlug(slug) {
  slugs = slugs.filter((p) => !(
    p.channel === slug.channel
    && p.value === slug.value
    && p.path === slug.path));
}

export function addType(type, allowRedefine = false) {
  if (!type.properties) {
    type.properties = {};
  }
  if (types[type.name] && !allowRedefine) {
    throw new Error(`Type ${type.name} is already defined`);
  }

  types[type.name] = mapType(type);
  contentByType[type.name] = {};
  workingCopiesByType[type.name] = {};
}

export function peekContent(type, id) {
  return contentByType[type]?.[id];
}

export function peekWorkingCopy(type, id) {
  return workingCopiesByType[type]?.[id];
}

export function peekSlugs() {
  return slugs;
}

async function sendEvent(type, id, event, visibleOnContent = []) {
  if (!pubSubListener) return;
  const message = {
    id,
    data: Buffer.from(JSON.stringify({
      event,
      type,
      id,
      updated: new Date(),
      visibleOnContent,
    })),
    attributes: { traceId: randomBytes(16).toString("hex") },
  };
  await pubSubListener(message);
}

export function addUserSetting(userId, type, key, value) {
  userSettings[userId] = userSettings[userId] || {};
  userSettings[userId][type] = userSettings[userId][type] || {};
  userSettings[userId][type][key] = value;
}

function interceptable(routeInterceptor, route) {
  return function (url, body) {
    const intercepted = interceptor(this.method, url, body);
    if (intercepted) return intercepted;

    const href = new URL(url, baseUrl);
    const req = {
      method: this.method,
      params: route.match(href.pathname).params,
      searchParams: href.searchParams,
      url,
      body,
    };

    const result = routeInterceptor(req);

    if (result && result[0] <= 299) {
      const type = req.params.type;
      const id = req.params.id;

      if (type && id && req.searchParams.get("deleteWorkingCopy") === "true") {
        delete workingCopiesByType[type]?.[id];
      }
    }

    return result;
  };
}

function initBasetypes() {
  clearBaseTypes();
  addType({
    name: "channel",
    properties: { attributes: { type: "object", properties: { name: { type: "string" } } } },
  });
  addType({
    name: "publishing-group",
    properties: { attributes: { type: "object", properties: { name: { type: "string" } } } },
  });
  addType({
    name: "article",
    properties: { attributes: { type: "object", properties: { name: { type: "string" }, headline: { type: "string" } } } },
    canHaveSlugs: true,
  });
}

function mapType(type) {
  type.title = type.title || type.name;
  type.pluralTitle = type.pluralTitle || type.title;
  addStandardProperties(type);
  addTypeSpecificProperties(type);
  type.ui = type.ui || {};
  type.ui.displayProperty = type.ui.displayProperty || "attributes.name";
  return type;
}

function addStandardProperties(type) {
  type.properties.editedBy = {
    type: "object",
    properties: {
      name: { type: "string", required: true },
      email: { type: "string", format: "email" },
      oneLoginId: { type: "string" },
    },
  };

  type.properties.active = {
    type: "boolean",
    description: "Archive state",
    required: true,
  };
  type.properties.created = {
    type: "datetime",
    readOnly: true,
  };

  type.properties.updated = {
    type: "datetime",
    readOnly: true,
  };

  applyDefaults(type.properties);
}

function addTypeSpecificProperties(type) {
  if (type.hasPublishedState) {
    type.properties.publishedState = {
      description: "published state",
      type: "enum",
      options: [ {
        value: "DRAFT",
        label: "DRAFT",
      },
      {
        value: "FINISHED",
        label: "FINISHED",
      },
      {
        value: "PUBLISHED",
        label: "PUBLISHED",
      },
      {
        value: "CANCELED",
        label: "CANCELED",
      } ],
      required: true,
    };
  }

  if (type.channelSpecific) {
    type.publishingGroupSpecific = true;
    type.properties.attributes.properties.channel = {
      type: "reference",
      referenceType: "channel",
      title: "Kanal",
      required: type.name !== "section" ? true : false, // Temp hack for backwards compatibility. Can be removed when we are master for sections.
    };
  }

  if (type.publishingGroupSpecific) {
    type.properties.publishingGroup = {
      type: "reference",
      referenceType: "publishing-group",
      ui: { hidden: true },
    };
  }

  if (type.hierarchical) {
    type.properties.attributes.properties.parent = {
      type: "reference",
      referenceType: type.name,
      title: "Förälder",
    };
  }
}

function applyDefaults(properties) {
  Object.keys(properties).forEach((propertyName) => {
    const property = properties[propertyName];

    if (property.type === "object") {
      applyDefaults(property.properties);
    }
    if (property.type === "enum") {
      property.options.forEach((option) => {
        if (!option.label) {
          option.label = option.value;
        }
      });
    }

    if (property.type !== "object") {
      property.title = property.title || propertyName;
    }
  });
}

function storeVersion(type, id, content) {
  if (!versionsMeta[type]) {
    versionsMeta[type] = {};
    versions[type] = {};
  }
  if (!versionsMeta[type][id]) {
    versionsMeta[type][id] = [];
    versions[type][id] = {};
  }
  versionsMeta[type][id].unshift({
    sequenceNumber: content.sequenceNumber,
    created: content.updated,
    path: `/${type}/${id}/versions/${content.sequenceNumber}`,
    publishedBy: "jan.banan@example.com",
  });
  versions[type][id][content.sequenceNumber] = content;
}

function addReferencingContent(type, id, referencingItems) {
  if (!referencedBy[type]) {
    referencedBy[type] = {};
  }
  referencedBy[type][id] = referencingItems;
}

// Finds already-added articles that reference the given article id through a
// content block link with an href of "article://<id>" (attributes.content[].link.href),
// mirroring searchContentLinkingToArticleInContent in the real tool-api's
// lib/database/mongo.js.
function findReferencingArticles(id) {
  const articles = contentByType.article || {};
  const target = `article://${id}`;

  return Object.keys(articles)
    .filter((articleId) => articleId !== id)
    .filter((articleId) => {
      const content = articles[articleId].attributes?.content;
      return Array.isArray(content) && content.some((block) => block.link?.href === target);
    })
    .map((articleId) => ({ id: articleId, type: "article" }));
}

// Mirrors the visibleOnContent computation in the real tool-api's saveContent
// (lib/routes/content.js): a published article that is of a TV article-type and is
// embedded into other, already-published articles reports those host articles as
// visibleOnContent, along with whether it is/was live.
function computeVisibleOnContent(type, id, content, existing) {
  if (type !== "article") return [];

  const articleTypeIds = content.attributes?.articleTypes || [];
  const articleTypes = contentByType["article-type"] || {};
  const isTV = articleTypeIds.some((articleTypeId) => articleTypes[articleTypeId]?.attributes?.isTV === true);
  if (!isTV) return [];

  const visibleOnContent = findReferencingArticles(id);
  if (!visibleOnContent.length) return [];

  const isLive = articleTypeIds.some((articleTypeId) => articleTypes[articleTypeId]?.attributes?.isLive === true);
  const oldArticleTypeIds = existing?.attributes?.articleTypes || [];
  const wasLive = oldArticleTypeIds.some((articleTypeId) => articleTypes[articleTypeId]?.attributes?.isLive === true);

  return visibleOnContent.map((ref) => ({ ...ref, attributes: { isTV, isLive, wasLive } }));
}

/**
 * Default Route handlers
 */

function putUserSetting(req) {
  const { userId, type, key } = req.params;
  const body = req.body;
  addUserSetting(userId, type, key, body);
  return [ 200, body ];
}

function getUserSetting(req) {
  const { userId, type, key } = req.params;
  const found = userSettings[userId]?.[type]?.[key];
  if (!found) {
    return [ 404 ];
  }

  return [ 200, found ];
}

function deleteUserSetting(req) {
  const { userId, type, key } = req.params;
  if (!userSettings[userId]?.[type]?.[key]) {
    return [ 404 ];
  }
  delete userSettings[userId][type][key];
  return [ 200 ];
}

function list(req) {
  const sizeParam = req.searchParams.get("size");
  const size = sizeParam ? parseInt(sizeParam) : 500;
  if (!(size >= 1 && size <= 1000)) {
    return [ 400 ];
  }

  const cursorParam = req.searchParams.get("cursor");
  const cursor = cursorParam ? parseCursor(cursorParam) : undefined;
  if (cursorParam && !cursor) {
    return [ 400 ];
  }

  const type = req.params.type;
  const parent = req.searchParams.get("parent");
  let ofType;
  if (type) {
    ofType = contentByType[type];
    if (!ofType) {
      return [ 404 ];
    }
  } else {
    ofType = Object.keys(contentByType).reduce((acc, t) => {
      return { ...acc, ...contentByType[t] };
    }, {});
  }
  const typeByContentId = {};
  for (const [ t, contentById ] of Object.entries(contentByType)) {
    for (const contentId of Object.keys(contentById)) {
      typeByContentId[contentId] = t;
    }
  }

  let items;
  if (parent) {
    if (parent === "none") {
      items = Object.keys(ofType).map((id) => {
        return {
          id,
          type: typeByContentId[id],
          content: ofType[id],
        };
      }).filter(({ content }) => !content.attributes.parent);
    } else {
      items = Object.keys(ofType).map((id) => {
        if (ofType[id].attributes.parent === parent) {
          return { id, content: ofType[id], type: ofType[id].type };
        }
      }).filter(Boolean);
    }
    items.forEach((item) => {
      item.hasChildren = Object.values(ofType).some((potentialChild) => potentialChild.attributes?.parent === item.id);
    });
  } else {
    items = Object.keys(ofType).map((id) => {
      return {
        id,
        type: typeByContentId[id],
        content: ofType[id],
      };
    });
  }

  const keyword = req.searchParams.get("keyword");
  if (keyword) {
    items = items.filter((item) => item.content.attributes.name.toLowerCase().includes(keyword.toLocaleLowerCase()));
  }

  const channel = req.searchParams.get("channel");
  if (channel) {
    const typeDefinition = types[type];
    if (typeDefinition.channelSpecific) {
      items = items.filter((item) => item.content.attributes.channel === channel);
    } else {
      items = items.filter((item) => item.content.attributes.channels.indexOf(channel) !== -1);
    }
  }

  const publishingGroup = req.searchParams.get("publishingGroup");
  if (publishingGroup) {
    items = items.filter((item) => item.content.publishingGroup === publishingGroup);
  }

  const onlyPublished = req.searchParams.get("onlyPublished");
  if (onlyPublished === "true") {
    items = items.filter((item) => {
      if (isScheduledInFuture(item.content)) {
        return false;
      }
      if (item.content.publishedState && item.content.publishedState !== "PUBLISHED") {
        return false;
      }
      return true;
    });
  }

  const activeState = req.searchParams.get("activeState");
  if (activeState) {
    items = items.filter((item) => {
      if (activeState === "active") {
        return item.content.active;
      }
      if (activeState === "inactive") {
        return !item.content.active;
      }
    });
  }

  const excludeFromPublishingEvents = req.searchParams.get("excludeFromPublishingEvents");
  if (excludeFromPublishingEvents === "true") {
    const excludeTypes = Object.values(types).filter((t) => t.excludeFromPublishingEvents).map((td) => td.name);
    items = items.filter((item) => {
      return excludeTypes.indexOf(item.type) === -1;
    });
  }

  const filterTypes = req.searchParams.getAll("type");
  if (filterTypes.length > 0) {
    items = items.filter((item) => filterTypes.includes(item.type));
  }

  // Same order and cursor semantics as tool-api: updated descending, then id ascending
  items.sort((a, b) => compareListingKeys(listingKey(a), listingKey(b)));
  if (cursor) {
    items = items.filter((item) => compareListingKeys(listingKey(item), cursor) > 0);
  }
  let responseItems = items.slice(0, size);

  let nextCursor;
  let nextUrl;
  if (responseItems.length === size) {
    const lastKey = listingKey(responseItems[responseItems.length - 1]);
    nextCursor = `${lastKey.updatedMs}|${lastKey.id}`;
    const nextUrlObj = new URL(req.url, baseUrl);
    nextUrlObj.searchParams.set("cursor", nextCursor);
    nextUrl = nextUrlObj.toString();
  }

  const fields = req.searchParams.getAll("fields").flatMap((f) => f.split(",")).map((f) => f.trim()).filter(Boolean);
  if (fields.length > 0) {
    responseItems = responseItems.map((item) => {
      const attributes = Object.fromEntries(
        Object.entries(item.content.attributes).filter(([ key ]) => fields.includes(key))
      );
      return { ...item, content: { ...item.content, attributes } };
    });
  }

  responseItems = JSON.parse(JSON.stringify(responseItems));
  responseItems.forEach((item) => {
    item.sequenceNumber = item.content.sequenceNumber;
    delete item.content.sequenceNumber;
  });

  const responseBody = { items: responseItems, nextCursor, next: nextUrl };
  return [ 200, responseBody ];
}

// The listing's sort key, in the same shape that parseCursor returns
function listingKey(item) {
  return { updatedMs: new Date(item.content.updated).getTime(), id: item.id };
}

// updated descending, then id ascending in code-unit order, as MongoDB sorts string _ids
function compareListingKeys(a, b) {
  if (a.updatedMs !== b.updatedMs) return b.updatedMs - a.updatedMs;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

// Mirrors tool-api's lib/parse-cursor.js, including its unanchored uuid check
function parseCursor(cursor) {
  const parts = cursor.split("|");
  if (parts.length !== 2) return;
  const ms = new Date(parseInt(parts[0])).getTime();
  if (isNaN(ms)) return;
  if (!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.test(parts[1])) return;
  return { updatedMs: ms, id: parts[1] };
}

async function requestSlug(req) {
  const slug = structuredClone(req.body || {});

  slug.channel = slug.channel || slug.channels[0];
  slug.path = slug.desiredPath;
  delete slug.desiredPath;
  slug.id = randomUUID();

  if (slug.publishTime === "") {
    return [ 400 ];
  }

  if (!slug.publishTime) {
    slug.publishTime = new Date().toISOString();
  }
  const matchingSlug = slugs.find((s) => s.channel === slug.channel && s.path === slug.path);

  if (matchingSlug && (matchingSlug.value !== slug.value || matchingSlug.valueType !== slug.valueType)) {
    return [ 409 ];
  }

  if (!matchingSlug) {
    slugs.push(slug);
  }

  const { valueType: type, value: id } = slug;
  const valueContent = contentByType[type] && contentByType[type][id];

  if (shouldSendPublishingEventMessage(types[type], valueContent)) {
    await sendEvent(type, id, "published");
  }

  const responseObject = {
    ids: [ slug.id ],
    path: slug.path,
  };
  return [ 200, responseObject ];
}

function shouldSendPublishingEventMessage(typeDefinition, valueContent) {
  if (!typeDefinition || !valueContent || !valueContent.attributes) return false;
  if (typeDefinition.hasPublishedState && valueContent.publishedState !== "PUBLISHED") return false;
  if (isScheduledInFuture(valueContent)) return false;

  return true;
}

// Mirrors the real tool-api's getSchedulingState (lib/routes/content.js) and
// excludeScheduled search filter: content is scheduled when its publish time
// (firstPublishTime, or lastPublishTime if missing) is in the future.
function isScheduledInFuture(content) {
  const publishTime = content.attributes?.firstPublishTime || content.attributes?.lastPublishTime;
  return Boolean(publishTime) && new Date(publishTime) > new Date();
}

function filterSlugsByValue(req) {
  const id = req.params.id;
  const filtered = slugs.filter((s) => s.value === id);
  filtered.sort((a, b) => {
    return b.publishTime.localeCompare(a.publishTime);
  });
  return [ 200, { slugs: filtered } ];
}

function filterSlugsByValues(req) {
  if (!req.body?.values) {
    return [ 400 ];
  }
  const response = {};
  req.body.values.forEach((value) => {
    response[value] = [];
  });
  slugs.forEach((slug) => {
    if (req.body.values.indexOf(slug.value) !== -1) {
      response[slug.value].push(slug);
    }
  });
  return [ 200, response ];
}

function getSlug(req) {
  const id = req.params.id;
  const slug = slugs.find((s) => s.id === id);
  if (!slug) {
    return [ 404 ];
  }
  return [ 200, slug ];
}

function deleteSlug(req) {
  const id = req.params.id;
  const slug = slugs.find((s) => s.id === id);
  if (!slug) {
    return [ 404 ];
  }
  slugs.splice(slugs.indexOf(slug), 1);
  return [ 200 ];
}

function slugsList(req) {
  let items = slugs;
  const channel = req.searchParams.get("channel");
  if (channel) {
    items = items.filter((item) => item.channel === channel);
  }

  const path = req.searchParams.get("path");
  if (path) {
    items = items.filter((item) => item.path === path);
  }

  const valueType = req.searchParams.get("valueType");
  if (valueType) {
    items = items.filter((item) => item.valueType === valueType);
  }

  const value = req.searchParams.get("value");
  if (value) {
    items = items.filter((item) => item.value === value);
  }

  const responseBody = { items };
  return [ 200, responseBody ];
}

function autocomplete(req) {
  if (!req.searchParams.get("keyword") || req.searchParams.get("keyword").length < 2) return [ 400 ];

  const type = req.params.type;
  const q = req.searchParams.get("keyword").trim().toLowerCase();
  const publishingGroup = req.searchParams.get("publishingGroup");
  const channel = req.searchParams.get("channel");
  const onlyPublished = req.searchParams.get("onlyPublished") === "true" && types[type].hasPublishedState;
  const ofType = contentByType[type];
  const result = Object.keys(ofType)
    .map((id) => {
      return { id, content: ofType[id] };
    })
    .filter(({ content }) => ` ${content.attributes.name.toLowerCase()}`.includes(` ${q}`))
    .filter(({ content }) => !publishingGroup || content.publishingGroup === publishingGroup)
    .filter(({ content }) => !channel || content.attributes.channel === channel || content.attributes.channels?.includes(channel))
    .filter(({ content }) => !onlyPublished || (content.publishedState === "PUBLISHED" && !isScheduledInFuture(content)))
    .map(({ id, content }) => {
      return {
        id,
        name: content.attributes.name,
        description: content.attributes.description,
        channels: types[type].channelSpecific ? [ content.attributes.channel ] : content.attributes.channels,
      };
    });

  const responseBody = { result };
  return [ 200, responseBody ];
}

function getWorkingCopy(req) {
  const { type, id } = req.params;
  const workingCopy = workingCopiesByType[type]?.[id];
  return workingCopy ? [ 200, workingCopy ] : [ 404 ];
}

function getContent(req) {
  const { type, id } = req.params;
  if (!id.match(uuidRegex)) {
    return [ 400 ];
  }
  const ofType = contentByType[type];
  if (!ofType) {
    return [ 404 ];
  }
  const content = ofType[id];
  if (!content) {
    return [ 404 ];
  }
  const headers = { "sequence-number": ofType[id].sequenceNumber };
  if (workingCopiesByType[type]?.[id]) {
    headers["working-copy-exists"] = true;
  }
  return [ 200, content, headers ];
}

function putWorkingCopy(req) {
  const { type, id } = req.params;

  const ofType = workingCopiesByType[type];
  if (!ofType) {
    return [ 404 ];
  }
  ofType[id] = structuredClone(req.body);

  return [ 200, ofType[id] ];
}

function putContent(req) {
  const { type, id } = req.params;
  if (!id.match(uuidRegex)) {
    return [ 400 ];
  }
  const ofType = contentByType[type];
  if (!ofType) {
    return [ 404 ];
  }
  let parsedSequenceNumber = 0;
  const sequenceNumber = req.searchParams.get("ifSequenceNumber");
  if (sequenceNumber !== null) {
    parsedSequenceNumber = parseInt(sequenceNumber);
    if (ofType[id] && (ofType[id].sequenceNumber !== parsedSequenceNumber)) {
      return [ 409 ];
    }
  }
  const existing = ofType[id];
  const storedObject = structuredClone(req.body);
  const now = new Date().toISOString();
  storedObject.updated = new Date().toISOString();
  if (!ofType[id]) {
    storedObject.created = now;
  }
  ofType[id] = { ...storedObject, sequenceNumber: parsedSequenceNumber + 1 };
  if (types[type].versioned) {
    storeVersion(type, id, ofType[id]);
  }
  const visibleOnContent = computeVisibleOnContent(type, id, storedObject, existing);
  sendEvent(type, id, "published", visibleOnContent);
  return [ 200, storedObject, { "sequence-number": parsedSequenceNumber + 1 } ];
}

function deleteWorkingCopy(req) {
  const { type, id } = req.params;
  delete workingCopiesByType[type]?.[id];
  return [ 200 ];
}

async function deleteContent(req) {
  const { type, id } = req.params;
  if (!id.match(uuidRegex)) {
    return [ 400 ];
  }
  const ofType = contentByType[type];
  if (!ofType || !ofType[id]) {
    return [ 404 ];
  }
  delete contentByType[type][id];
  await sendEvent(type, id, "unpublished");
  return [ 200 ];
}

function search(req) {
  let matchingContent = Object.keys(contentByType).flatMap((typeName) => {
    if (req.body.types && !req.body.types.includes(typeName)) {
      return [];
    }
    const ofType = contentByType[typeName];
    const ids = Object.keys(ofType);

    return ids.filter((id) => matchesSearchFilters(req.body, types[typeName], ofType[id])).map((id) => {
      const content = ofType[id];
      const hit = {
        type: typeName,
        id,
        subType: content.attributes?.type,
        title: content.attributes?.name,
        text: extractSearchText(types[typeName], content),
        relevanceScore: 1,
        channels: searchChannels(types[typeName], content),
      };

      if (req.body.returnContent) {
        hit.content = content;
      }

      return hit;
    });
  });

  if (req.body.q) {
    // Like the real search's title^2 boost: a match in the searchText text counts half as much.
    const fieldWeights = { title: 1, text: 0.5 };
    const prefix = req.body.behavior === "prefix";
    const queryTerms = [ ...new Set(req.body.q.trim().toLowerCase().split(/\s+/)) ]
      .map((term) => (prefix ? term.replace(/\*+$/, "").replaceAll("\"", "") : term));
    const matches = (term, tokens) => (prefix ? tokens.some((token) => token.startsWith(term)) : tokens.includes(term));

    matchingContent = matchingContent.filter((potentialHit) => {
      const matchedByField = Object.entries(fieldWeights).map(([ field, weight ]) => {
        const tokens = (potentialHit[field] || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
        const matched = queryTerms.filter((term) => matches(term, tokens));
        return { matched, score: weight * matched.length / (tokens.length || 1) };
      });
      const matchedTerms = new Set(matchedByField.flatMap(({ matched }) => matched));

      // Simplified relevance: the best field's weighted share of tokens matched, so an exact
      // title scores 1 regardless of how much searchText text the content carries.
      potentialHit.relevanceScore = Math.max(...matchedByField.map(({ score }) => score));

      return prefix ? matchedTerms.size === queryTerms.length : matchedTerms.size > 0;
    });
  }

  if (req.body.groupByType) {
    return groupedSearch(req.body, matchingContent);
  }

  if (req.body.sort && Array.isArray(req.body.sort) && req.body.sort.length > 0) {
    matchingContent.sort((aObj, bObj) => {
      const a = aObj[req.body.sort[0].by];
      const b = bObj[req.body.sort[0].by];
      if (typeof a === "string" && typeof b === "string") {
        if (req.body.sort[0].order === "asc") {
          return a.localeCompare(b);
        }
        return b.localeCompare(a);
      }
    });
  }

  const from = req.body.from || 0;
  let size = req.body.size || matchingContent.length;

  if (req.body.from && req.body.size) {
    size = req.body.from + req.body.size;
  }

  // Deliberately omitted in flat mode to keep the hit shape existing consumers rely on.
  const hits = matchingContent.slice(from, size).map((hit) => {
    const flatHit = { ...hit };
    delete flatHit.subType;
    delete flatHit.relevanceScore;
    return flatHit;
  });
  return [ 200, { hits, total: matchingContent.length } ];
}

// Mirrors grouped mode in the real tool-api's search (lib/search/index.js). Only its
// code-level validations are mirrored, not the swagger schema checks.
function groupedSearch(searchQuery, hits) {
  if (!searchQuery.types?.length || new Set(searchQuery.types).size > 100) return [ 400 ];
  if ([ "sort", "from", "size", "trackHits" ].some((field) => searchQuery[field] !== undefined)) return [ 400 ];

  const splitTypes = searchQuery.groupByType.splitBySubType ?? [];
  if (splitTypes.some((type) => !searchQuery.types.includes(type))) return [ 400 ];

  const groupSize = searchQuery.groupByType.size ?? 5;
  const ratio = searchQuery.groupByType.minScoreRatio;
  const byScore = (a, b) => b.relevanceScore - a.relevanceScore;

  function trim(bucketHits) {
    const sorted = bucketHits.sort(byScore).slice(0, groupSize);
    if (!sorted.length || !ratio) return sorted;
    const topScore = sorted[0].relevanceScore;
    return sorted.filter((hit) => hit.relevanceScore >= ratio * topScore);
  }

  function bucketBy(items, key) {
    const buckets = {};
    for (const item of items) {
      buckets[item[key]] ??= [];
      buckets[item[key]].push(item);
    }
    return buckets;
  }

  const groups = {};
  for (const [ type, typeHits ] of Object.entries(bucketBy(hits, "type"))) {
    const groupHits = splitTypes.includes(type)
      ? Object.values(bucketBy(typeHits.filter((hit) => hit.subType !== undefined && hit.subType !== null), "subType")).flatMap(trim).sort(byScore)
      : trim(typeHits);
    if (groupHits.length) groups[type] = { hits: groupHits };
  }
  return [ 200, { groups } ];
}

// Mirrors the real tool-api's search filters (lib/search/filters.js): channel and
// publishing group filters match content whose value is among the requested ones
// OR that lacks the field entirely (global content). Active filtering is
// controlled by explicit activeStatus values.
function matchesSearchFilters(searchQuery, typeDefinition, content) {
  if (searchQuery.channels?.length) {
    const channels = searchChannels(typeDefinition, content);
    const matchesChannel = [].concat(channels ?? []).some((channel) => searchQuery.channels.includes(channel));
    if (channels !== undefined && !matchesChannel) {
      return false;
    }
  }

  if (searchQuery.publishingGroups?.length) {
    if (content.publishingGroup !== undefined && !searchQuery.publishingGroups.includes(content.publishingGroup)) {
      return false;
    }
  }

  if (searchQuery.activeStatus === "ACTIVE" && content.active !== true) {
    return false;
  }
  if (searchQuery.activeStatus === "INACTIVE" && content.active === true) {
    return false;
  }
  if (!searchQuery.activeStatus && content.active !== true) {
    return false;
  }
  if (searchQuery.anyOfStatuses?.length && !searchQuery.anyOfStatuses.includes(content.publishedState)) {
    return false;
  }
  if (searchQuery.excludeScheduled === true && isScheduledInFuture(content)) {
    return false;
  }

  return true;
}

// Mirrors extractSearchChannels in the real tool-api's search indexing:
// channelSpecific types index [attributes.channel], types with a channels property
// index attributes.channels ("" when unset, which unlike undefined does NOT match
// a channel filter), and all other types index nothing (matches any channel filter).
function searchChannels(typeDefinition, content) {
  if (typeDefinition?.channelSpecific) {
    return [ content.attributes?.channel ];
  }
  if (typeDefinition?.properties?.attributes?.properties?.channels) {
    if (!content.attributes?.channels?.length) {
      return "";
    }
    return content.attributes.channels;
  }
  return undefined;
}

// Mirrors the searchText half of extractSearchTextAndDescription in the real tool-api's
// lib/search-index.js, walking properties like its traverseProperties: every string or
// rich-text content-blocks property marked searchText contributes to the hit's text.
// Like the real traversal, array items and dictionary values are only descended into
// when they are objects, so an array directly inside an array is not searched.
function extractSearchText(typeDefinition, content) {
  const texts = [];

  const visit = (property, value, nestedInCollection = false) => {
    if (!property || !value) return;

    if (property.type === "object") {
      Object.entries(property.properties || {}).forEach(([ propertyName, child ]) => visit(child, value[propertyName]));
    } else if (property.type === "array" && Array.isArray(value) && !nestedInCollection) {
      value.forEach((item) => visit(property.items, item, true));
    } else if (property.type === "dictionary" && typeof value === "object" && !nestedInCollection) {
      Object.values(value).forEach((item) => visit(property.values, item, true));
    }

    if (!property.searchText) return;
    if (property.type === "string") {
      texts.push(value);
    } else if (property.type === "content-blocks" && Array.isArray(value)) {
      texts.push(...value.filter((block) => block?.type === "rich-text").map((block) => block.text));
    }
  };

  visit({ type: "object", properties: typeDefinition?.properties }, content);
  return texts.join(" ");
}

function getTypes() {
  return [ 200, Object.values(types) ];
}

function getVersions(req) {
  const { type, id } = req.params;
  return [ 200, { items: versionsMeta?.[type]?.[id] } ];
}

function getVersion(req) {
  const { type, id, version } = req.params;
  return [ 200, versions[type][id][version] ];
}

function getReferencedBy(req) {
  const { type, id } = req.params;
  return [ 200, referencedBy[type]?.[id] || [] ];
}

function getSignedUploadUrl(req) {
  const kindOfFile = req.url.split("/")[1];
  const filename = req.searchParams.get("filename");
  const contentType = req.searchParams.get("contentType");
  const filepath = `/${randomUUID()}/${filename}`;

  if (kindOfFile === "external-files" && !EXTERNAL_FILES_ALLOWED_CONTENT_TYPES.includes(contentType)) {
    return [ 400, `contentType must be one of: ${EXTERNAL_FILES_ALLOWED_CONTENT_TYPES.join(", ")}` ];
  }

  const gcsBaseUrl = `https://gcs-${kindOfFile}-bucket`;
  const headers = kindOfFile === "external-files" ? EXTERNAL_FILES_UPLOAD_HEADERS : undefined;

  const upload = nock(gcsBaseUrl)
    .intercept(filepath, "PUT")
    .optionally();
  for (const [ name, value ] of Object.entries(headers || {})) {
    upload.matchHeader(name, value);
  }
  upload.reply(200);

  return [ 200, {
    contentType: contentType || "application/octet-stream",
    filepath,
    url: `${gcsBaseUrl}${filepath}`,
    ...(headers && { headers }),
  } ];
}
