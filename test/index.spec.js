import { randomUUID } from "crypto";
import { createRequire } from "module";
import { expect } from "chai";
import nock from "nock";
import fetch from "node-fetch";

import * as fakeToolApi from "../index.js";

const nockMajorVersion = Number(createRequire(import.meta.url)("nock/package.json").version.split(".")[0]);

const baseUrl = "https://fake-tool-api-test";
describe("Fake tool api", () => {
  const events = [];
  const id = randomUUID();

  beforeEach(() => {
    fakeToolApi.init(baseUrl, (msg) => {
      events.push(JSON.parse(msg.data));
    });
    fakeToolApi.addType({ name: "article" }, true);
    events.length = 0;
  });

  describe("working-copy", () => {
    it("should support PUT:ing working copy", async () => {
      await putJson(`${baseUrl}/article/${id}/working-copy`, { name: "Hello" });
      const getRes = await fetch(`${baseUrl}/article/${id}/working-copy`);
      const article = await getRes.json();
      expect(article.name).to.eql("Hello");
      expect(fakeToolApi.peekWorkingCopy("article", id).name).to.eql("Hello");

    });

    it("should support adding working copies via api", async () => {
      fakeToolApi.addWorkingCopy("article", id, { name: "Hi" });
      const getRes = await fetch(`${baseUrl}/article/${id}/working-copy`);
      const article = await getRes.json();
      expect(article.name).to.eql("Hi");
      expect(fakeToolApi.peekWorkingCopy("article", id).name).to.eql("Hi");
    });

    it("should support deleting working copies", async () => {
      fakeToolApi.addWorkingCopy("article", id, { name: "Hi" });
      await fetch(`${baseUrl}/article/${id}/working-copy`, { method: "DELETE" });
      expect(fakeToolApi.peekWorkingCopy("article", id)).to.not.exist;
    });

    it("should support auto-removal of working copies if query is set", async () => {
      fakeToolApi.addContent("article", id, { headline: "TODO" });
      fakeToolApi.addWorkingCopy("article", id, { headline: "Working title..." });
      await putJson(`${baseUrl}/article/${id}?deleteWorkingCopy=true`, { headline: "I think I got it now!" });
      expect(fakeToolApi.peekWorkingCopy("article", id)).to.not.exist;
    });

    it("should not auto-remove working copy if query is set but request is not OK", async () => {
      fakeToolApi.intercept((method, url) => {
        if (method === "GET" && url.includes(`/article/${id}`)) {
          return [ 404 ];
        }
      });

      fakeToolApi.addWorkingCopy("article", id, { headline: "Title" });
      await fetch(`${baseUrl}/article/${id}?deleteWorkingCopy=true`);
      expect(fakeToolApi.peekWorkingCopy("article", id).headline).to.eql("Title");
    });
  });

  describe("#deleteContent", () => {

    it("should return 200 when delete:ing content", async () => {
      fakeToolApi.addContent("article", id, { headline: "Hej" });
      await fetch(`${baseUrl}/article/${id}`);
      const res = await fetch(`${baseUrl}/article/${id}`, { method: "DELETE" });
      expect(res.status).to.eql(200);
      expect(events).to.have.length(2);
      expect(events[1]).to.have.property("event", "unpublished");
      expect(events[1]).to.have.property("id", id);
      expect(events[1]).to.have.property("type", "article");
    });

    it("should return 404 when delete:ing non-existing content", async () => {
      const res = await fetch(`${baseUrl}/article/${randomUUID()}`, { method: "DELETE" });
      expect(res.status).to.eql(404);
    });
    it("should return 404 when delete:ing previously deteted content", async () => {
      fakeToolApi.addContent("article", id, { headline: "Hej" });
      let res = await fetch(`${baseUrl}/article/${id}`);
      expect(res.status).to.eql(200);
      res = await fetch(`${baseUrl}/article/${id}`, { method: "DELETE" });
      expect(res.status).to.eql(200);
      res = await fetch(`${baseUrl}/article/${id}`, { method: "DELETE" });
      expect(res.status).to.eql(404);
    });
  });

  describe("#addContent", () => {

    it("should make content get:ble after adding it", async () => {
      fakeToolApi.addContent("article", id, { headline: "Hej" });
      const res = await fetch(`${baseUrl}/article/${id}`);
      const data = await res.json();
      expect(data.headline).to.eql("Hej");
    });

    it("should notify registered pubsub-listener for each change", () => {
      fakeToolApi.addContent("article", id, { headline: "Event?" });
      expect(events).to.have.length(1);
      expect(events[0]).to.have.property("event", "published");
      expect(events[0]).to.have.property("id", id);
      expect(events[0]).to.have.property("type", "article");
    });

    it("should not notify registered pubsub-listener if skipEvents param is supplied", () => {
      fakeToolApi.addContent("article", id, { headline: "Event?" }, true);
      expect(events).to.eql([]);
    });

  });

  describe("#addType", () => {
    beforeEach(() => {
      fakeToolApi.clearBaseTypes();
    });

    it("should let user know if a type has already been defined", () => {
      fakeToolApi.addType({ name: "test" });
      expect(() => fakeToolApi.addType({ name: "test" })).to.throw("Type test is already defined");
    });

    it("should allow type redefinitions if explicitly set", async () => {
      fakeToolApi.addType({ name: "test" });
      fakeToolApi.addType({
        name: "test",
        properties: { attributes: { type: "object", properties: { cool: { type: "string" } } } },
      }, true);

      const res = await fetch(`${baseUrl}/types`);
      const types = await res.json();
      expect(types[0].properties.attributes.properties).to.have.property("cool");
    });
  });

  describe("#addSlug", () => {
    it("should set default publishTime, if not given", async () => {
      await fakeToolApi.addSlug({});

      const slugs = fakeToolApi.peekSlugs();
      expect(slugs).to.have.length(1);
      expect(slugs[0]).to.have.property("publishTime");
      expect(slugs[0].publishTime).to.be.a("string");
    });
  });

  describe("#removeSlug", () => {
    const channel = "channel";
    beforeEach(() => {
      [ 1, 2, 3 ].forEach(async (i) => {
        await fakeToolApi.addSlug({
          channel,
          path: `/path-${i}`,
          value: `value-${i}`,

        });
      });
    });

    it("should remove the given slug", () => {
      const originalSlugs = fakeToolApi.peekSlugs();
      expect(originalSlugs).to.have.length(3);

      fakeToolApi.removeSlug({ channel, path: "/path-2", value: "value-2" });

      const slugs = fakeToolApi.peekSlugs();
      expect(slugs).to.have.length(2);
      expect(slugs.find((slug) => slug.path === "/path-2")).to.not.exist;
    });

    it("should not remove non-existing slug", () => {
      const originalSlugs = fakeToolApi.peekSlugs();
      expect(originalSlugs).to.have.length(3);

      fakeToolApi.removeSlug({ channel, path: "/non-existing-path", value: "value-2" });

      const slugs = fakeToolApi.peekSlugs();
      expect(slugs).to.have.length(3);
    });
  });

  describe("PUT /content", () => {

    it("should reject non-uuid ids", async () => {
      const res = await putJson(`${baseUrl}/article/clearly-not-an-uuid`, {});
      expect(res.status).to.eql(400);
    });

    it("should allow microsoft reserved guids", async () => {
      // Fourth part of guid starts with a c
      let res = await putJson(`${baseUrl}/article/c8ada615-4e8b-26fd-cb97-c038bfa6e8e6`, {});
      expect(res.status).to.eql(200);

      // Fourth part of guid starts with a d
      res = await putJson(`${baseUrl}/article/c8ada615-4e8b-26fd-db97-c038bfa6e8e6`, {});
      expect(res.status).to.eql(200);
    });

    it("should reject content of unknown type", async () => {
      const res = await putJson(`${baseUrl}/craZy-stuff/${id}`, {});
      expect(res.status).to.eql(404);
    });

    it("should make content get:ble after adding it", async () => {
      await putJson(`${baseUrl}/article/${id}`, { headline: "Blah" });
      const res = await fetch(`${baseUrl}/article/${id}`);
      const data = await res.json();
      expect(data.headline).to.eql("Blah");
    });

    it("should increase version number for each updatde", async () => {
      await putJson(`${baseUrl}/article/${id}`, { headline: "Blah" });
      expect(fakeToolApi.peekContent("article", id).sequenceNumber).to.eql(1);
      await putJson(`${baseUrl}/article/${id}?ifSequenceNumber=1`, { headline: "Blah 2" });
      expect(fakeToolApi.peekContent("article", id).sequenceNumber).to.eql(2);
      await putJson(`${baseUrl}/article/${id}?ifSequenceNumber=2`, { headline: "Blah 3" });
      expect(fakeToolApi.peekContent("article", id).sequenceNumber).to.eql(3);
    });

    it("should notify registered pubsub-listener for each change", async () => {
      await putJson(`${baseUrl}/article/${id}`, { headline: "Event?" });
      expect(events).to.have.length(1);
      expect(events[0]).to.have.property("event", "published");
      expect(events[0]).to.have.property("id", id);
      expect(events[0]).to.have.property("type", "article");
    });
  });

  describe("GET /content", () => {
    it("should return working-copy-exists header when entity has working copy", async () => {
      await putJson(`${baseUrl}/article/${id}`, { headline: "Blah" });
      await putJson(`${baseUrl}/article/${id}/working-copy`, { headline: "Habla" });
      const res = await fetch(`${baseUrl}/article/${id}`);
      const workingCopyExists = res.headers.get("working-copy-exists");
      expect(workingCopyExists).to.eql("true");
    });
  });

  describe("GET /referenced-by", () => {
    it("should return already-added articles that link to this article via a content-block", async () => {
      const referencingId = randomUUID();
      const otherId = randomUUID();
      await fakeToolApi.addContent("article", referencingId, { attributes: { name: "referencing", content: [ { link: { href: `article://${id}` } } ] } });
      await fakeToolApi.addContent("article", otherId, { attributes: { name: "unrelated" } });

      await fakeToolApi.addContent("article", id, { headline: "Hej" });

      const res = await fetch(`${baseUrl}/article/${id}/referenced-by`, {});
      const references = await res.json();
      expect(references).to.eql([ { id: referencingId, type: "article" } ]);
    });

    it("should return an empty list when no already-added article links to this article", async () => {
      fakeToolApi.addContent("article", id, { headline: "Hej" });
      const res = await fetch(`${baseUrl}/article/${id}/referenced-by`, {});
      const references = await res.json();
      expect(references).to.eql([]);
    });
  });

  describe("visibleOnContent events", () => {
    it("should include host articles embedding a published TV article in visibleOnContent", async () => {
      const articleTypeId = randomUUID();
      const videoArticleId = randomUUID();
      const hostArticleId1 = randomUUID();
      const hostArticleId2 = randomUUID();

      fakeToolApi.addType({ name: "article-type" });
      await fakeToolApi.addContent("article-type", articleTypeId, { attributes: { isTV: true } });

      await fakeToolApi.addContent("article", hostArticleId1, { attributes: { name: "host 1", content: [ { link: { href: `article://${videoArticleId}` } } ] } });
      await fakeToolApi.addContent("article", hostArticleId2, { attributes: { name: "host 2", content: [ { link: { href: `article://${videoArticleId}` } } ] } });
      events.length = 0;

      await fakeToolApi.addContent("article", videoArticleId, { attributes: { name: "video", articleTypes: [ articleTypeId ] } });

      expect(events).to.have.length(1);
      expect(events[0].visibleOnContent).to.have.deep.members([
        { id: hostArticleId1, type: "article", attributes: { isTV: true, isLive: false, wasLive: false } },
        { id: hostArticleId2, type: "article", attributes: { isTV: true, isLive: false, wasLive: false } },
      ]);
    });

    it("should report isLive based on the article's current article-types", async () => {
      const articleTypeId = randomUUID();
      const videoArticleId = randomUUID();
      const hostArticleId = randomUUID();

      fakeToolApi.addType({ name: "article-type" });
      await fakeToolApi.addContent("article-type", articleTypeId, { attributes: { isTV: true, isLive: true } });
      await fakeToolApi.addContent("article", hostArticleId, { attributes: { name: "host", content: [ { link: { href: `article://${videoArticleId}` } } ] } });
      events.length = 0;

      await fakeToolApi.addContent("article", videoArticleId, { attributes: { name: "video", articleTypes: [ articleTypeId ] } });

      expect(events[0].visibleOnContent).to.deep.include({ id: hostArticleId, type: "article", attributes: { isTV: true, isLive: true, wasLive: false } });
    });

    it("should report wasLive based on the article's article-types before this update", async () => {
      const liveArticleTypeId = randomUUID();
      const nonLiveArticleTypeId = randomUUID();
      const videoArticleId = randomUUID();
      const hostArticleId = randomUUID();

      fakeToolApi.addType({ name: "article-type" });
      await fakeToolApi.addContent("article-type", liveArticleTypeId, { attributes: { isTV: true, isLive: true } });
      await fakeToolApi.addContent("article-type", nonLiveArticleTypeId, { attributes: { isTV: true, isLive: false } });
      await fakeToolApi.addContent("article", hostArticleId, { attributes: { name: "host", content: [ { link: { href: `article://${videoArticleId}` } } ] } });
      await fakeToolApi.addContent("article", videoArticleId, { attributes: { name: "video", articleTypes: [ liveArticleTypeId ] } });
      events.length = 0;

      await fakeToolApi.addContent("article", videoArticleId, { attributes: { name: "video", articleTypes: [ nonLiveArticleTypeId ] } });

      expect(events[0].visibleOnContent).to.deep.include({ id: hostArticleId, type: "article", attributes: { isTV: true, isLive: false, wasLive: true } });
    });

    it("should not include visibleOnContent for embedded articles that are not of a TV article-type", async () => {
      const articleTypeId = randomUUID();
      const videoArticleId = randomUUID();
      const hostArticleId = randomUUID();

      fakeToolApi.addType({ name: "article-type" });
      await fakeToolApi.addContent("article-type", articleTypeId, { attributes: { isTV: false } });
      await fakeToolApi.addContent("article", hostArticleId, { attributes: { name: "host", content: [ { link: { href: `article://${videoArticleId}` } } ] } });
      events.length = 0;

      await fakeToolApi.addContent("article", videoArticleId, { attributes: { name: "video", articleTypes: [ articleTypeId ] } });

      expect(events[0].visibleOnContent).to.eql([]);
    });

    it("should default visibleOnContent to an empty list for non-article content", async () => {
      await fakeToolApi.addContent("channel", randomUUID(), { attributes: { name: "A channel" } });
      expect(events[0].visibleOnContent).to.eql([]);
    });
  });

  describe("user settings", () => {
    it("should support CRUD routes", async () => {
      const userId = randomUUID();
      const settings = { a: "b", b: "a" };
      const crudUrl = `${baseUrl}/user-setting/${userId}/my-type/my-key`;

      let response = await putJson(crudUrl, settings);
      let data = await response.json();
      expect(data).to.eql(settings);

      response = await fetch(crudUrl);
      data = await response.json();
      expect(data).to.eql(settings);

      const updatedSetting = { a: "c" };
      response = await putJson(crudUrl, updatedSetting);
      data = await response.json();
      expect(data).to.eql(updatedSetting);

      response = await fetch(crudUrl);
      data = await response.json();
      expect(data).to.eql(updatedSetting);

      response = await fetch(crudUrl, { method: "DELETE" });
      expect(response.status).to.eql(200);

      response = await fetch(crudUrl);
      expect(response.status).to.eql(404);

      response = await fetch(crudUrl, { method: "DELETE" });
      expect(response.status).to.eql(404);

      // Never seen type
      const unseenUserId = randomUUID();
      let url = `${baseUrl}/user-setting/${unseenUserId}/unseen-type/my-key`;
      response = await fetch(url);
      expect(response.status).to.eql(404);
      response = await fetch(url, { method: "DELETE" });
      expect(response.status).to.eql(404);

      // Never seen user
      url = `${baseUrl}/user-setting/${unseenUserId}/unseen-type/my-key`;
      response = await fetch(url);
      expect(response.status).to.eql(404);
      response = await fetch(url, { method: "DELETE" });
      expect(response.status).to.eql(404);
    });

    it("is supported to add user settings using the module", async () => {
      const userId = randomUUID();
      const settings = { a: "b", b: "a" };
      fakeToolApi.addUserSetting(userId, "my-type", "my-key", settings);

      const crudUrl = `${baseUrl}/user-setting/${userId}/my-type/my-key`;
      const response = await fetch(crudUrl);
      const data = await response.json();
      expect(data).to.eql(settings);
    });
  });

  describe("POST /search", () => {
    it("should default to active content when posting empty object", async () => {
      const activeContentId = randomUUID();
      fakeToolApi.addContent("article", activeContentId, { attributes: { name: "banana" }, active: true });
      const inactiveContentId = randomUUID();
      fakeToolApi.addContent("article", inactiveContentId, { attributes: { name: "orange" }, active: false });
      const missingActiveContentId = randomUUID();
      fakeToolApi.addContent("article", missingActiveContentId, { attributes: { name: "pear" } });

      const response = await postJson(`${baseUrl}/search`, {});
      const responseBody = await response.json();

      expect(response.status).to.eql(200);
      expect(responseBody).to.have.property("hits");
      const activeContentHit = responseBody.hits.find((hit) => hit.id === activeContentId);
      const inactiveContentHit = responseBody.hits.find((hit) => hit.id === inactiveContentId);
      const missingActiveContentHit = responseBody.hits.find((hit) => hit.id === missingActiveContentId);
      expect(activeContentHit).to.exist;
      expect(activeContentHit).to.have.property("type", "article");
      expect(activeContentHit).to.have.property("title", "banana");
      expect(activeContentHit).to.not.have.property("content");
      expect(inactiveContentHit).to.not.exist;
      expect(missingActiveContentHit).to.not.exist;
      expect(responseBody).to.have.property("total", 1);
    });

    it("should filter by text query in attributes.name field", async () => {
      const matchingId = randomUUID();
      fakeToolApi.addContent("article", matchingId, { attributes: { name: "banana " }, active: true });
      const notMatchingId = randomUUID();
      fakeToolApi.addContent("article", notMatchingId, { attributes: { name: "orange " }, active: true });

      const response = await postJson(`${baseUrl}/search`, { q: "banana" });
      const responseBody = await response.json();
      expect(responseBody.hits).to.have.length(1);
      expect(responseBody.hits[0].id).to.eql(matchingId);
    });

    describe("properties marked as searchText", () => {
      const eventType = {
        name: "event",
        properties: {
          attributes: { type: "object", properties: { name: { type: "string" } } },
          description: { type: "string", searchText: true },
          internalNote: { type: "string" },
          details: { type: "object", properties: { summary: { type: "string", searchText: true } } },
          body: { type: "content-blocks", searchText: true },
          altNames: { type: "array", items: { type: "string", searchText: true } },
          steps: { type: "array", items: { type: "object", properties: { text: { type: "string", searchText: true } } } },
          translations: { type: "dictionary", keys: { type: "string" }, values: { type: "string", searchText: true } },
        },
      };

      const searchIds = async (q, extra = {}) => {
        const response = await postJson(`${baseUrl}/search`, { q, types: [ "event" ], ...extra });
        return (await response.json()).hits.map((hit) => hit.id);
      };

      beforeEach(() => {
        fakeToolApi.addType(eventType, true);
      });

      it("should find content on a word that only exists in a searchText string property", async () => {
        const matchingId = randomUUID();
        fakeToolApi.addContent("event", matchingId, { attributes: { name: "Stadsfesten" }, description: "Fyrverkeri vid hamnen", active: true });
        fakeToolApi.addContent("event", randomUUID(), { attributes: { name: "Loppis" }, description: "Allt ska bort", active: true });

        expect(await searchIds("hamnen")).to.eql([ matchingId ]);
      });

      it("should return the searchText text on the hit", async () => {
        const eventId = randomUUID();
        fakeToolApi.addContent("event", eventId, { attributes: { name: "Stadsfesten" }, description: "Fyrverkeri vid hamnen", altNames: [ "Kalaset" ], active: true });

        const response = await postJson(`${baseUrl}/search`, { types: [ "event" ] });
        const [ hit ] = (await response.json()).hits;
        expect(hit.text).to.equal("Fyrverkeri vid hamnen Kalaset");
      });

      it("should still score an exact title match as 1 when the content has searchText text", async () => {
        const withDescriptionId = randomUUID();
        fakeToolApi.addContent("event", withDescriptionId, { attributes: { name: "Stadsfesten" }, description: "Fyrverkeri vid hamnen hela kvällen", active: true });
        const withoutDescriptionId = randomUUID();
        fakeToolApi.addContent("event", withoutDescriptionId, { attributes: { name: "Stadsfesten" }, active: true });

        const response = await postJson(`${baseUrl}/search`, { q: "stadsfesten", types: [ "event" ], groupByType: { minScoreRatio: 0.9 } });
        const { hits } = (await response.json()).groups.event;
        expect(hits.map((hit) => hit.id)).to.have.members([ withDescriptionId, withoutDescriptionId ]);
      });

      it("should rank a title match above a searchText-only match regardless of insertion order", async () => {
        const descriptionOnlyId = randomUUID();
        fakeToolApi.addContent("event", descriptionOnlyId, { attributes: { name: "Loppis" }, description: "Stadsfesten", active: true });
        const titleId = randomUUID();
        fakeToolApi.addContent("event", titleId, { attributes: { name: "Stadsfesten" }, description: "Fyrverkeri", active: true });

        const response = await postJson(`${baseUrl}/search`, { q: "stadsfesten", types: [ "event" ], groupByType: {} });
        const { hits } = (await response.json()).groups.event;
        expect(hits.map((hit) => hit.id)).to.eql([ titleId, descriptionOnlyId ]);
      });

      it("should ignore null blocks in a searchText content-blocks property", async () => {
        const blocksId = randomUUID();
        fakeToolApi.addContent("event", blocksId, { attributes: { name: "B" }, body: [ null, { type: "rich-text", text: "hattrick" } ], active: true });

        expect(await searchIds("hattrick")).to.eql([ blocksId ]);
      });

      it("should not match searchText items of an array nested directly in another array, like the real traversal", async () => {
        fakeToolApi.addType({ name: "matrix", properties: { attributes: { type: "object", properties: { name: { type: "string" } } }, rows: { type: "array", items: { type: "array", items: { type: "string", searchText: true } } } } }, true);
        fakeToolApi.addContent("matrix", randomUUID(), { attributes: { name: "M" }, rows: [ [ "hamnen" ] ], active: true });

        const response = await postJson(`${baseUrl}/search`, { q: "hamnen", types: [ "matrix" ] });
        expect((await response.json()).hits).to.eql([]);
      });

      it("should tolerate array properties without items and values that are not arrays", async () => {
        fakeToolApi.addType({ name: "loose", properties: { attributes: { type: "object", properties: { name: { type: "string" } } }, list: { type: "array" }, body: { type: "content-blocks", searchText: true } } }, true);
        const looseId = randomUUID();
        fakeToolApi.addContent("loose", looseId, { attributes: { name: "L" }, list: [ "a" ], body: "plain text", active: true });

        const response = await postJson(`${baseUrl}/search`, { types: [ "loose" ] });
        expect(response.status).to.equal(200);
        expect((await response.json()).hits.map((hit) => hit.id)).to.eql([ looseId ]);
      });

      it("should find content with prefix behavior on a word that only exists in a searchText string property", async () => {
        const matchingId = randomUUID();
        fakeToolApi.addContent("event", matchingId, { attributes: { name: "Stadsfesten" }, description: "Fyrverkeri vid hamnen", active: true });

        expect(await searchIds("hamn*", { behavior: "prefix" })).to.eql([ matchingId ]);
      });

      it("should not find content on a word that only exists in a property without searchText", async () => {
        fakeToolApi.addContent("event", randomUUID(), { attributes: { name: "Stadsfesten" }, description: "Fyrverkeri", internalNote: "hamnen", active: true });

        expect(await searchIds("hamnen")).to.eql([]);
      });

      it("should find content on a searchText property nested in an object", async () => {
        const nestedId = randomUUID();
        fakeToolApi.addContent("event", nestedId, { attributes: { name: "A" }, details: { summary: "insidan" }, active: true });

        expect(await searchIds("insidan")).to.eql([ nestedId ]);
      });

      it("should find content in rich-text blocks of a searchText content-blocks property", async () => {
        const blocksId = randomUUID();
        fakeToolApi.addContent("event", blocksId, { attributes: { name: "B" }, body: [ { type: "rich-text", text: "hattrick" }, { type: "image", text: "osynlig" } ], active: true });

        expect(await searchIds("hattrick")).to.eql([ blocksId ]);
        expect(await searchIds("osynlig")).to.eql([]);
      });

      it("should find content on searchText items in an array", async () => {
        const arrayId = randomUUID();
        fakeToolApi.addContent("event", arrayId, { attributes: { name: "C" }, altNames: [ "Festivalen", "Kalaset" ], active: true });

        expect(await searchIds("kalaset")).to.eql([ arrayId ]);
      });

      it("should find content on searchText properties of objects in an array", async () => {
        const arrayOfObjectsId = randomUUID();
        fakeToolApi.addContent("event", arrayOfObjectsId, { attributes: { name: "D" }, steps: [ { text: "Vispa" }, { text: "Grädda" } ], active: true });

        expect(await searchIds("grädda")).to.eql([ arrayOfObjectsId ]);
      });

      it("should find content on searchText values in a dictionary", async () => {
        const dictionaryId = randomUUID();
        fakeToolApi.addContent("event", dictionaryId, { attributes: { name: "E" }, translations: { en: "Fireworks", de: "Feuerwerk" }, active: true });

        expect(await searchIds("feuerwerk")).to.eql([ dictionaryId ]);
      });
    });

    it("should include content when returnContent: true", async () => {
      const content1Id = randomUUID();
      fakeToolApi.addContent("article", content1Id, { attributes: { name: "banana" }, active: true });
      const content2Id = randomUUID();
      fakeToolApi.addContent("article", content2Id, { attributes: { name: "orange" }, active: true });

      const response = await postJson(`${baseUrl}/search`, { returnContent: true });
      const responseBody = await response.json();

      expect(response.status).to.eql(200);
      expect(responseBody).to.have.property("hits");
      const content1Hit = responseBody.hits.find((hit) => hit.id === content1Id);
      expect(content1Hit).to.exist;
      expect(content1Hit).to.have.property("content");
      expect(content1Hit.content).to.have.property("attributes");
      expect(content1Hit.content.attributes).to.have.property("name", "banana");
    });

    it("should support filtering by type", async () => {
      const channelId = randomUUID();
      fakeToolApi.addContent("channel", channelId, { attributes: { name: "name" }, active: true });
      const publishingGroupId = randomUUID();
      fakeToolApi.addContent("publishing-group", publishingGroupId, { attributes: { name: "name" }, active: true });
      const articleId = randomUUID();
      fakeToolApi.addContent("article", articleId, { attributes: { name: "name" }, active: true });

      const response = await postJson(`${baseUrl}/search`, { types: [ "publishing-group", "channel" ] });
      const responseBody = await response.json();

      expect(response.status).to.eql(200);
      expect(responseBody).to.have.property("hits");
      expect(responseBody.total).to.equal(2);
      const ids = responseBody.hits.map((hit) => hit.id);
      expect(ids).to.include(publishingGroupId);
      expect(ids).to.include(channelId);
    });

    it("should support sorting by given text attribute in ascending order", async () => {
      const content1Id = randomUUID();
      fakeToolApi.addContent("article", content1Id, { attributes: { name: "banana" }, active: true });
      const content2Id = randomUUID();
      fakeToolApi.addContent("article", content2Id, { attributes: { name: "apple" }, active: true });

      const response = await postJson(`${baseUrl}/search`, { sort: [ { by: "title", order: "asc" } ] });
      const responseBody = await response.json();

      expect(response.status).to.eql(200);
      expect(responseBody).to.have.property("hits");
      expect(responseBody.hits).to.have.length(2);

      expect(responseBody.hits[0].title).to.equal("apple");
      expect(responseBody.hits[1].title).to.equal("banana");
    });

    it("should support sorting by given text attribute in descending order", async () => {
      const content1Id = randomUUID();
      fakeToolApi.addContent("article", content1Id, { attributes: { name: "apple" }, active: true });
      const content2Id = randomUUID();
      fakeToolApi.addContent("article", content2Id, { attributes: { name: "banana" }, active: true });

      const response = await postJson(`${baseUrl}/search`, { sort: [ { by: "title", order: "desc" } ] });
      const responseBody = await response.json();

      expect(response.status).to.eql(200);
      expect(responseBody).to.have.property("hits");
      expect(responseBody.hits).to.have.length(2);

      expect(responseBody.hits[0].title).to.equal("banana");
      expect(responseBody.hits[1].title).to.equal("apple");
    });

    it("should return number of hits based on size parameter", async () => {
      const content1Id = randomUUID();
      fakeToolApi.addContent("article", content1Id, { attributes: { name: "apple" }, active: true });
      const content2Id = randomUUID();
      fakeToolApi.addContent("article", content2Id, { attributes: { name: "banana" }, active: true });
      const response = await postJson(`${baseUrl}/search`, { size: 1 });
      expect(response.status).to.eql(200);
      const responseBody = await response.json();
      expect(responseBody.hits).to.have.length(1);
      expect(responseBody.hits[0].title).to.equal("apple");
    });

    it("should support paging through results", async () => {
      const content1Id = randomUUID();
      fakeToolApi.addContent("article", content1Id, { attributes: { name: "apple" }, active: true });
      const content2Id = randomUUID();
      fakeToolApi.addContent("article", content2Id, { attributes: { name: "banana" }, active: true });
      const response = await postJson(`${baseUrl}/search`, { from: 1, size: 1 });
      expect(response.status).to.eql(200);
      const responseBody = await response.json();
      expect(responseBody.hits).to.have.length(1);
      expect(responseBody.hits[0].title).to.equal("banana");
    });

    it("should find articles where any term starts with the search query using prefix behavior", async () => {
      const content1Id = randomUUID();
      fakeToolApi.addContent("article", content1Id, { attributes: { name: "apple" }, active: true });
      const content2Id = randomUUID();
      fakeToolApi.addContent("article", content2Id, { attributes: { name: "bananas in pyjamas" }, active: true });
      const content3Id = randomUUID();
      fakeToolApi.addContent("article", content3Id, { attributes: { name: "pyjamas" }, active: true });

      const response = await postJson(`${baseUrl}/search`, { q: "pyjam* banan*", behavior: "prefix" });
      expect(response.status).to.eql(200);
      const responseBody = await response.json();
      expect(responseBody.hits).to.have.length(1);
      expect(responseBody.hits[0].title).to.equal("bananas in pyjamas");
    });

    it("should find articles with the phrase search query using prefix behavior", async () => {
      const content1Id = randomUUID();
      fakeToolApi.addContent("article", content1Id, { attributes: { name: "apple" }, active: true });
      const content2Id = randomUUID();
      fakeToolApi.addContent("article", content2Id, { attributes: { name: "Ö-viks hamnar" }, active: true });

      const response = await postJson(`${baseUrl}/search`, { q: "\"Ö-v\"ik*", behavior: "prefix" });
      expect(response.status).to.eql(200);
      const responseBody = await response.json();
      expect(responseBody.hits).to.have.length(1);
      expect(responseBody.hits[0].title).to.equal("Ö-viks hamnar");
    });

    it("should return no articles when no term starts with the search query using prefix behavior", async () => {
      const content1Id = randomUUID();
      fakeToolApi.addContent("article", content1Id, { attributes: { name: "apple" }, active: true });
      const content2Id = randomUUID();
      fakeToolApi.addContent("article", content2Id, { attributes: { name: "bananas in pyjamas" }, active: true });

      const response = await postJson(`${baseUrl}/search`, { q: "pear*", behavior: "prefix" });
      expect(response.status).to.eql(200);
      const responseBody = await response.json();
      expect(responseBody.hits).to.have.length(0);
    });

    describe("filtering by channels", () => {
      it("should filter channel specific content on its channel attribute", async () => {
        fakeToolApi.addType({
          name: "channel-specific-type",
          channelSpecific: true,
          properties: { attributes: { type: "object", properties: { name: { type: "string" } } } },
        });
        const channelAId = randomUUID();
        const channelBId = randomUUID();
        const inAId = randomUUID();
        fakeToolApi.addContent("channel-specific-type", inAId, { attributes: { name: "in a", channel: channelAId }, active: true });
        const inBId = randomUUID();
        fakeToolApi.addContent("channel-specific-type", inBId, { attributes: { name: "in b", channel: channelBId }, active: true });

        const response = await postJson(`${baseUrl}/search`, { channels: [ channelAId ] });
        expect(response.status).to.eql(200);
        const responseBody = await response.json();
        expect(responseBody.hits.map((hit) => hit.id)).to.eql([ inAId ]);
        expect(responseBody.hits[0].channels).to.eql([ channelAId ]);
      });

      it("should filter content with a channels attribute on any of its channels", async () => {
        fakeToolApi.addType({
          name: "multi-channel-type",
          properties: {
            attributes: {
              type: "object",
              properties: {
                name: { type: "string" },
                channels: { type: "references", referenceType: "channel" },
              },
            },
          },
        });
        const channelAId = randomUUID();
        const channelBId = randomUUID();
        const inABId = randomUUID();
        fakeToolApi.addContent("multi-channel-type", inABId, { attributes: { name: "in ab", channels: [ channelAId, channelBId ] }, active: true });
        const inAId = randomUUID();
        fakeToolApi.addContent("multi-channel-type", inAId, { attributes: { name: "in a", channels: [ channelAId ] }, active: true });
        const withoutChannelsId = randomUUID();
        fakeToolApi.addContent("multi-channel-type", withoutChannelsId, { attributes: { name: "without channels", channels: [] }, active: true });

        const response = await postJson(`${baseUrl}/search`, { channels: [ channelBId ] });
        expect(response.status).to.eql(200);
        const responseBody = await response.json();
        expect(responseBody.hits.map((hit) => hit.id)).to.eql([ inABId ]);
      });

      it("should let content of types without channels match any channel filter", async () => {
        const channelId = randomUUID();
        const articleId = randomUUID();
        fakeToolApi.addContent("article", articleId, { attributes: { name: "global article" }, active: true });

        const response = await postJson(`${baseUrl}/search`, { channels: [ channelId ] });
        expect(response.status).to.eql(200);
        const responseBody = await response.json();
        expect(responseBody.hits.map((hit) => hit.id)).to.include(articleId);
      });
    });

    describe("filtering by publishing groups", () => {
      it("should filter publishing group specific content, letting content without publishing group match", async () => {
        fakeToolApi.addType({
          name: "pg-specific-type",
          publishingGroupSpecific: true,
          properties: { attributes: { type: "object", properties: { name: { type: "string" } } } },
        });
        const pg1Id = randomUUID();
        const pg2Id = randomUUID();
        const inPg1Id = randomUUID();
        fakeToolApi.addContent("pg-specific-type", inPg1Id, { attributes: { name: "in pg1" }, publishingGroup: pg1Id, active: true });
        const inPg2Id = randomUUID();
        fakeToolApi.addContent("pg-specific-type", inPg2Id, { attributes: { name: "in pg2" }, publishingGroup: pg2Id, active: true });
        const globalArticleId = randomUUID();
        fakeToolApi.addContent("article", globalArticleId, { attributes: { name: "global article" }, active: true });

        const response = await postJson(`${baseUrl}/search`, { publishingGroups: [ pg1Id ] });
        expect(response.status).to.eql(200);
        const responseBody = await response.json();
        const ids = responseBody.hits.map((hit) => hit.id);
        expect(ids).to.include(inPg1Id);
        expect(ids).to.include(globalArticleId);
        expect(ids).to.not.include(inPg2Id);
      });
    });

    describe("filtering by active status", () => {
      let activeId, inactiveId;
      beforeEach(() => {
        activeId = randomUUID();
        fakeToolApi.addContent("article", activeId, { attributes: { name: "active article" }, active: true });
        inactiveId = randomUUID();
        fakeToolApi.addContent("article", inactiveId, { attributes: { name: "inactive article" }, active: false });
      });

      it("should only return active content for activeStatus ACTIVE", async () => {
        const response = await postJson(`${baseUrl}/search`, { activeStatus: "ACTIVE" });
        expect(response.status).to.eql(200);
        const responseBody = await response.json();
        expect(responseBody.hits.map((hit) => hit.id)).to.eql([ activeId ]);
      });

      it("should only return content that is not active for activeStatus INACTIVE", async () => {
        const missingActiveId = randomUUID();
        fakeToolApi.addContent("article", missingActiveId, { attributes: { name: "unknown status article" } });

        const response = await postJson(`${baseUrl}/search`, { activeStatus: "INACTIVE" });
        expect(response.status).to.eql(200);
        const responseBody = await response.json();
        const ids = responseBody.hits.map((hit) => hit.id);
        expect(ids).to.include(inactiveId);
        expect(ids).to.include(missingActiveId);
        expect(ids).to.not.include(activeId);
      });

      it("should return all content for activeStatus BOTH", async () => {
        const unknownStatusId = randomUUID();
        fakeToolApi.addContent("article", unknownStatusId, { attributes: { name: "unknown status article" } });

        const response = await postJson(`${baseUrl}/search`, { activeStatus: "BOTH" });
        expect(response.status).to.eql(200);
        const responseBody = await response.json();
        const ids = responseBody.hits.map((hit) => hit.id);
        expect(ids).to.include(activeId);
        expect(ids).to.include(inactiveId);
        expect(ids).to.include(unknownStatusId);
      });
    });

    describe("grouped search (groupByType)", () => {
      beforeEach(() => {
        fakeToolApi.addType({ name: "tag" }, true);
        fakeToolApi.addType({ name: "other" }, true);
      });

      it("should group hits by type and omit hits, total and empty groups", async () => {
        const article1Id = randomUUID();
        fakeToolApi.addContent("article", article1Id, { attributes: { name: "banana" }, active: true });
        const article2Id = randomUUID();
        fakeToolApi.addContent("article", article2Id, { attributes: { name: "banana split" }, active: true });
        const inactiveArticleId = randomUUID();
        fakeToolApi.addContent("article", inactiveArticleId, { attributes: { name: "banana" }, active: false });
        const tagId = randomUUID();
        fakeToolApi.addContent("tag", tagId, { attributes: { name: "banana tag" }, active: true });
        fakeToolApi.addContent("other", randomUUID(), { attributes: { name: "orange" }, active: true });

        const response = await postJson(`${baseUrl}/search`, { q: "banana", types: [ "article", "tag", "other" ], groupByType: {} });
        expect(response.status).to.eql(200);
        const responseBody = await response.json();

        expect(responseBody).to.not.have.property("hits");
        expect(responseBody).to.not.have.property("total");
        expect(responseBody).to.have.property("groups");
        expect(responseBody.groups).to.not.have.property("other");

        expect(responseBody.groups.article.hits.map((hit) => hit.id)).to.have.members([ article1Id, article2Id ]);
        expect(responseBody.groups.article.hits[0].relevanceScore).to.be.at.least(responseBody.groups.article.hits[1].relevanceScore);

        expect(responseBody.groups.tag.hits).to.have.length(1);
        const tagHit = responseBody.groups.tag.hits[0];
        expect(tagHit).to.have.property("id", tagId);
        expect(tagHit).to.have.property("type", "tag");
        expect(tagHit).to.have.property("title", "banana tag");
        expect(tagHit).to.have.property("relevanceScore").that.is.a("number");
        expect(tagHit).to.not.have.property("content");
      });

      it("should cap hits per group with groupByType.size, defaulting to 5", async () => {
        for (let i = 0; i < 6; i++) {
          fakeToolApi.addContent("article", randomUUID(), { attributes: { name: `banana ${i}` }, active: true });
        }

        const capped = await postJson(`${baseUrl}/search`, { q: "banana", types: [ "article" ], groupByType: { size: 2 } });
        expect((await capped.json()).groups.article.hits).to.have.length(2);

        const defaulted = await postJson(`${baseUrl}/search`, { q: "banana", types: [ "article" ], groupByType: {} });
        expect((await defaulted.json()).groups.article.hits).to.have.length(5);
      });

      it("should include content in grouped hits when returnContent: true", async () => {
        const articleId = randomUUID();
        fakeToolApi.addContent("article", articleId, { attributes: { name: "banana" }, active: true });

        const response = await postJson(`${baseUrl}/search`, { q: "banana", types: [ "article" ], groupByType: {}, returnContent: true });
        const responseBody = await response.json();

        expect(responseBody.groups.article.hits[0]).to.have.nested.property("content.attributes.name", "banana");
      });

      it("should trim weak hits per group with groupByType.minScoreRatio", async () => {
        const strongId = randomUUID();
        fakeToolApi.addContent("article", strongId, { attributes: { name: "banana" }, active: true });
        const weakId = randomUUID();
        fakeToolApi.addContent("article", weakId, { attributes: { name: "banana split sundae" }, active: true });

        const trimmed = await postJson(`${baseUrl}/search`, { q: "banana", types: [ "article" ], groupByType: { minScoreRatio: 0.5 } });
        expect((await trimmed.json()).groups.article.hits.map((hit) => hit.id)).to.eql([ strongId ]);

        const lenient = await postJson(`${baseUrl}/search`, { q: "banana", types: [ "article" ], groupByType: { minScoreRatio: 0.01 } });
        expect((await lenient.json()).groups.article.hits.map((hit) => hit.id)).to.have.members([ strongId, weakId ]);
      });

      it("should apply size per subType for types in groupByType.splitBySubType", async () => {
        const personId = randomUUID();
        fakeToolApi.addContent("tag", personId, { attributes: { name: "banana", type: "person" }, active: true });
        fakeToolApi.addContent("tag", randomUUID(), { attributes: { name: "banana person two", type: "person" }, active: true });
        const organizationId = randomUUID();
        fakeToolApi.addContent("tag", organizationId, { attributes: { name: "banana org", type: "organization" }, active: true });
        fakeToolApi.addContent("tag", randomUUID(), { attributes: { name: "banana org two", type: "organization" }, active: true });
        fakeToolApi.addContent("tag", randomUUID(), { attributes: { name: "banana untyped" }, active: true });
        fakeToolApi.addContent("article", randomUUID(), { attributes: { name: "banana" }, active: true });
        fakeToolApi.addContent("article", randomUUID(), { attributes: { name: "banana two" }, active: true });

        const response = await postJson(`${baseUrl}/search`, {
          q: "banana",
          types: [ "article", "tag" ],
          groupByType: { size: 1, splitBySubType: [ "tag" ] },
        });
        expect(response.status).to.eql(200);
        const responseBody = await response.json();

        const tagHits = responseBody.groups.tag.hits;
        expect(tagHits.map((hit) => hit.id)).to.eql([ personId, organizationId ]);
        expect(tagHits.map((hit) => hit.subType)).to.eql([ "person", "organization" ]);
        expect(responseBody.groups.article.hits).to.have.length(1);
      });

      it("should exclude hits with null subType from split groups", async () => {
        const personId = randomUUID();
        fakeToolApi.addContent("tag", personId, { attributes: { name: "banana", type: "person" }, active: true });
        fakeToolApi.addContent("tag", randomUUID(), { attributes: { name: "banana", type: null }, active: true });

        const response = await postJson(`${baseUrl}/search`, { q: "banana", types: [ "tag" ], groupByType: { splitBySubType: [ "tag" ] } });
        const responseBody = await response.json();

        expect(responseBody.groups.tag.hits.map((hit) => hit.id)).to.eql([ personId ]);
      });

      it("should not let repeated query terms inflate relevanceScore", async () => {
        const articleId = randomUUID();
        fakeToolApi.addContent("article", articleId, { attributes: { name: "banana" }, active: true });

        const response = await postJson(`${baseUrl}/search`, { q: "banana banana", types: [ "article" ], groupByType: {} });
        const responseBody = await response.json();

        expect(responseBody.groups.article.hits[0]).to.have.property("relevanceScore", 1);
      });

      it("should reject invalid grouped requests", async () => {
        fakeToolApi.addContent("article", randomUUID(), { attributes: { name: "banana" }, active: true });
        const invalidBodies = [
          { q: "banana", groupByType: {} },
          { q: "banana", types: [], groupByType: {} },
          { q: "banana", types: [ "article" ], groupByType: {}, sort: [ { by: "title", order: "asc" } ] },
          { q: "banana", types: [ "article" ], groupByType: {}, from: 1 },
          { q: "banana", types: [ "article" ], groupByType: {}, size: 1 },
          { q: "banana", types: [ "article" ], groupByType: {}, trackHits: true },
          { q: "banana", types: [ "article" ], groupByType: { splitBySubType: [ "tag" ] } },
          { q: "banana", types: Array.from({ length: 101 }, (_, i) => `type-${i}`), groupByType: {} },
        ];

        for (const body of invalidBodies) {
          const response = await postJson(`${baseUrl}/search`, body);
          expect(response.status, JSON.stringify(body)).to.eql(400);
        }
      });

      it("should leave flat search unchanged", async () => {
        const articleId = randomUUID();
        fakeToolApi.addContent("article", articleId, { attributes: { name: "banana", type: "news" }, active: true });

        const response = await postJson(`${baseUrl}/search`, { q: "banana" });
        const responseBody = await response.json();

        expect(responseBody).to.not.have.property("groups");
        expect(responseBody).to.have.property("total", 1);
        expect(responseBody.hits[0]).to.have.property("id", articleId);
        expect(responseBody.hits[0]).to.not.have.property("subType");
        expect(responseBody.hits[0]).to.not.have.property("relevanceScore");
      });
    });

    describe("filtering by anyOfStatuses", () => {
      let draftId, publishedId, canceledId;
      beforeEach(() => {
        fakeToolApi.addType({
          name: "stateful-article",
          properties: { attributes: { type: "object", properties: { name: { type: "string" } } } },
          hasPublishedState: true,
        }, true);
        draftId = randomUUID();
        fakeToolApi.addContent("stateful-article", draftId, { attributes: { name: "draft" }, publishedState: "DRAFT", active: true });
        publishedId = randomUUID();
        fakeToolApi.addContent("stateful-article", publishedId, { attributes: { name: "published" }, publishedState: "PUBLISHED", active: true });
        canceledId = randomUUID();
        fakeToolApi.addContent("stateful-article", canceledId, { attributes: { name: "canceled" }, publishedState: "CANCELED", active: true });
      });

      it("should only return content in the given status", async () => {
        const response = await postJson(`${baseUrl}/search`, { anyOfStatuses: [ "PUBLISHED" ] });
        expect(response.status).to.eql(200);
        const responseBody = await response.json();
        expect(responseBody.hits.map((hit) => hit.id)).to.eql([ publishedId ]);
      });

      it("should return content in any of several given statuses", async () => {
        const response = await postJson(`${baseUrl}/search`, { anyOfStatuses: [ "DRAFT", "CANCELED" ] });
        expect(response.status).to.eql(200);
        const responseBody = await response.json();
        expect(responseBody.hits.map((hit) => hit.id)).to.have.members([ draftId, canceledId ]);
      });

      it("should not filter on status when anyOfStatuses is empty", async () => {
        const response = await postJson(`${baseUrl}/search`, { anyOfStatuses: [] });
        expect(response.status).to.eql(200);
        const responseBody = await response.json();
        expect(responseBody.hits.map((hit) => hit.id)).to.have.members([ draftId, publishedId, canceledId ]);
      });

      it("should combine with activeStatus", async () => {
        const inactivePublishedId = randomUUID();
        fakeToolApi.addContent("stateful-article", inactivePublishedId, { attributes: { name: "inactive" }, publishedState: "PUBLISHED", active: false });

        const defaultResponse = await postJson(`${baseUrl}/search`, { anyOfStatuses: [ "PUBLISHED" ] });
        const defaultIds = (await defaultResponse.json()).hits.map((hit) => hit.id);
        expect(defaultIds).to.eql([ publishedId ]);

        const bothResponse = await postJson(`${baseUrl}/search`, { anyOfStatuses: [ "PUBLISHED" ], activeStatus: "BOTH" });
        const bothIds = (await bothResponse.json()).hits.map((hit) => hit.id);
        expect(bothIds).to.have.members([ publishedId, inactivePublishedId ]);
      });
    });

    describe("filtering by onlyPublished", () => {
      const oneDay = 24 * 60 * 60 * 1000;
      let ids;
      beforeEach(() => {
        const yesterday = new Date(Date.now() - oneDay).toISOString();
        const tomorrow = new Date(Date.now() + oneDay).toISOString();
        fakeToolApi.addType({
          name: "with-publish-times-and-state",
          properties: {
            attributes: {
              type: "object",
              properties: {
                name: { type: "string" },
                firstPublishTime: { type: "string" },
                lastPublishTime: { type: "string" },
              },
            },
          },
          hasPublishedState: true,
        },
        true
        );
        fakeToolApi.addType({
          name: "with-publish-times",
          properties: {
            attributes: {
              type: "object",
              properties: {
                name: { type: "string" },
                firstPublishTime: { type: "string" },
                lastPublishTime: { type: "string" },
              },
            },
          },
        },
        true
        );
        ids = {
          withoutTimes: randomUUID(),
          publishedYesterday: randomUUID(),
          scheduledTomorrow: randomUUID(),
          onlyLastPublishTimeInFuture: randomUUID(),
          firstInPastLastInFuture: randomUUID(),
          draft: randomUUID(),
          withoutPublishedState: randomUUID(),
          withoutPublishedStateScheduled: randomUUID(),
        };
        const add = (contentId, times, publishedState = "PUBLISHED") =>
          fakeToolApi.addContent("with-publish-times-and-state",
            contentId,
            { active: true, publishedState, attributes: { name: "hundar", ...times } });
        add(ids.withoutTimes, {});
        add(ids.publishedYesterday, { firstPublishTime: yesterday });
        add(ids.scheduledTomorrow, { firstPublishTime: tomorrow });
        add(ids.onlyLastPublishTimeInFuture, { lastPublishTime: tomorrow });
        add(ids.firstInPastLastInFuture, { firstPublishTime: yesterday, lastPublishTime: tomorrow });
        add(ids.draft, { firstPublishTime: yesterday }, "DRAFT");
        fakeToolApi.addContent("with-publish-times", ids.withoutPublishedState, { active: true, attributes: { name: "hundar", firstPublishTime: yesterday } });
        fakeToolApi.addContent("with-publish-times", ids.withoutPublishedStateScheduled, { active: true, attributes: { name: "hundar", firstPublishTime: tomorrow } });
      });

      async function searchIds(body) {
        const response = await postJson(`${baseUrl}/search`, { types: [ "with-publish-times-and-state", "with-publish-times" ], ...body });
        expect(response.status).to.eql(200);
        return (await response.json()).hits.map((hit) => hit.id);
      }

      it("should exclude content whose publish time is in the future when onlyPublished is true", async () => {
        expect(await searchIds({ onlyPublished: true })).to.have.members(
          [ ids.withoutTimes,
            ids.publishedYesterday,
            ids.firstInPastLastInFuture,
            ids.withoutPublishedState,
          ]);
      });

      it("should not exclude anything when onlyPublished is false", async () => {
        expect(await searchIds({ onlyPublished: false })).to.have.members(Object.values(ids));
      });

      it("should not exclude anything when onlyPublished is not given", async () => {
        expect(await searchIds({})).to.have.members(Object.values(ids));
      });
    });
  });

  describe("GET /:type/all", () => {
    it("should only return the attributes specified in the fields parameter", async () => {
      const type = "section";
      fakeToolApi.addType({
        name: "section",
        hierarchical: true,
        publishingGroupSpecific: true,
        properties: {
          attributes: { type: "object", properties: { name: { type: "string", title: "Name" } } },
          migrationSource: { type: "string" },
        },
      });
      const sectionId = randomUUID();
      const parentId = randomUUID();
      await fakeToolApi.addContent(type, sectionId, {
        active: true,
        attributes: { name: "Alkoholfri dryck", parent: parentId, description: "some text" },
        migrationSource: "apply-sections",
        publishingGroup: randomUUID(),
      });

      const response = await fetch(`${baseUrl}/${type}/all?fields=name%2Cparent`);
      expect(response.status).to.eql(200);
      const responseBody = await response.json();
      expect(responseBody.items.map((item) => item.id)).to.eql([ sectionId ]);
      expect(responseBody.items[0].content.attributes).to.eql({ name: "Alkoholfri dryck", parent: parentId });
      expect(fakeToolApi.peekContent(type, sectionId).attributes).to.have.property("description", "some text");
    });

    [ "", "/article" ].forEach((typePrefix) => {
      describe(`paging when called as ${typePrefix}/all`, () => {
        async function addArticles(updatedTimes) {
          const added = [];
          for (const updated of updatedTimes) {
            const articleId = randomUUID();
            await fakeToolApi.addContent("article", articleId, { attributes: {}, updated }, true);
            added.push({ id: articleId, updated });
          }
          return added;
        }

        async function getAll(params = {}) {
          const response = await fetch(`${baseUrl}${typePrefix}/all?${new URLSearchParams(params)}`);
          return { status: response.status, body: response.status === 200 ? await response.json() : undefined };
        }

        const ids = (items) => items.map((item) => item.id);

        it("orders items by updated descending, then id ascending", async () => {
          const [ newest, oldest, ...tied ] = await addArticles([
            "2026-01-03T00:00:00.000Z",
            "2026-01-01T00:00:00.000Z",
            "2026-01-02T00:00:00.000Z",
            "2026-01-02T00:00:00.000Z",
            "2026-01-02T00:00:00.000Z",
          ]);

          const { body } = await getAll();
          expect(ids(body.items)).to.eql([ newest.id, ...ids(tied).sort(), oldest.id ]);
        });

        it("returns a <updatedMs>|<id> nextCursor that the next page continues from", async () => {
          await addArticles([
            "2026-01-05T00:00:00.000Z",
            "2026-01-04T00:00:00.000Z",
            "2026-01-04T00:00:00.000Z",
            "2026-01-03T00:00:00.000Z",
            "2026-01-02T00:00:00.000Z",
          ]);
          const { body: all } = await getAll();

          const page1 = await getAll({ size: 2 });
          const second = page1.body.items[1];
          expect(page1.body.nextCursor).to.eql(`${new Date(second.content.updated).getTime()}|${second.id}`);
          expect(page1.body.next).to.contain(`cursor=${encodeURIComponent(page1.body.nextCursor)}`);
          expect(page1.body.next).to.contain(`${typePrefix}/all`);

          const page2 = await getAll({ size: 2, cursor: page1.body.nextCursor });
          const page3 = await getAll({ size: 2, cursor: page2.body.nextCursor });

          const pagedIds = [ page1, page2, page3 ].flatMap((page) => ids(page.body.items));
          expect(pagedIds).to.eql(ids(all.items));
          expect(page3.body.items).to.have.length(1);
          expect(page3.body).to.not.have.property("nextCursor");
          expect(page3.body).to.not.have.property("next");
        });

        it("returns a nextCursor when the final page is full", async () => {
          await addArticles([ "2026-01-02T00:00:00.000Z", "2026-01-01T00:00:00.000Z" ]);

          const page1 = await getAll({ size: 2 });
          expect(page1.body.items).to.have.length(2);
          expect(page1.body).to.have.property("nextCursor");

          const page2 = await getAll({ size: 2, cursor: page1.body.nextCursor });
          expect(page2.body.items).to.eql([]);
          expect(page2.body).to.not.have.property("nextCursor");
        });

        it("defaults size to 500", async () => {
          await addArticles(Array.from({ length: 501 }, (_, i) => new Date(Date.UTC(2026, 0, 1) + i).toISOString()));

          const { body } = await getAll();
          expect(body.items).to.have.length(500);
          expect(body).to.have.property("nextCursor");
        });

        it("returns one page, not every item, for a cursor without size", async () => {
          const [ first, ...rest ] = await addArticles([
            "2026-01-03T00:00:00.000Z",
            "2026-01-02T00:00:00.000Z",
            "2026-01-01T00:00:00.000Z",
          ]);

          const page1 = await getAll({ size: 1 });
          expect(ids(page1.body.items)).to.eql([ first.id ]);

          const page2 = await getAll({ cursor: page1.body.nextCursor });
          expect(ids(page2.body.items)).to.eql(ids(rest));
        });

        [ "0", "1001" ].forEach((size) => {
          it(`returns 400 when size is ${size}`, async () => {
            expect((await getAll({ size })).status).to.eql(400);
          });
        });

        [ "bla", "a|b5c6b7d8-285c-4c8e-bfc4-a5661c9c95b2", "1661769936249|banan", "1" ].forEach((cursor) => {
          it(`returns 400 for the malformed cursor ${cursor}`, async () => {
            expect((await getAll({ cursor })).status).to.eql(400);
          });
        });
      });
    });

    describe("filtering by onlyPublished", () => {
      const oneDay = 24 * 60 * 60 * 1000;
      let ids;
      beforeEach(() => {
        const yesterday = new Date(Date.now() - oneDay).toISOString();
        const tomorrow = new Date(Date.now() + oneDay).toISOString();
        fakeToolApi.addType({ name: "stateful-article", hasPublishedState: true }, true);
        ids = {
          published: randomUUID(),
          draft: randomUUID(),
          scheduledTomorrow: randomUUID(),
          onlyLastPublishTimeInFuture: randomUUID(),
          firstInPastLastInFuture: randomUUID(),
        };
        const add = (contentId, publishedState, times) =>
          fakeToolApi.addContent("stateful-article", contentId, { publishedState, attributes: { ...times } });
        add(ids.published, "PUBLISHED", { firstPublishTime: yesterday });
        add(ids.draft, "DRAFT", {});
        add(ids.scheduledTomorrow, "PUBLISHED", { firstPublishTime: tomorrow });
        add(ids.onlyLastPublishTimeInFuture, "PUBLISHED", { lastPublishTime: tomorrow });
        add(ids.firstInPastLastInFuture, "PUBLISHED", { firstPublishTime: yesterday, lastPublishTime: tomorrow });
      });

      it("should exclude unpublished and scheduled content when onlyPublished is true", async () => {
        const response = await fetch(`${baseUrl}/stateful-article/all?onlyPublished=true`);
        expect(response.status).to.eql(200);
        const responseBody = await response.json();
        expect(responseBody.items.map((item) => item.id)).to.have.members([ ids.published, ids.firstInPastLastInFuture ]);
      });

      it("should return everything when onlyPublished is not given", async () => {
        const response = await fetch(`${baseUrl}/stateful-article/all`);
        expect(response.status).to.eql(200);
        const responseBody = await response.json();
        expect(responseBody.items.map((item) => item.id)).to.have.members(Object.values(ids));
      });
    });
  });

  describe("GET /:type/autocomplete", () => {
    it("should require a search query", async () => {
      const response = await fetch(`${baseUrl}/article/autocomplete`);
      expect(response.status).to.eql(400);
    });

    it("should return matching content", async () => {
      const channels = [ randomUUID(), randomUUID() ];
      const content1Id = randomUUID();
      fakeToolApi.addContent("article", content1Id, { attributes: { name: "banana melon kiwi lemon", channels } });
      const content2Id = randomUUID();
      fakeToolApi.addContent("article", content2Id, { attributes: { name: "orange" } });

      const response = await fetch(`${baseUrl}/article/autocomplete?keyword=${encodeURIComponent("melon ki")}`);
      const responseBody = await response.json();

      expect(response.status).to.eql(200);
      expect(responseBody).to.have.property("result");
      expect(responseBody.result).to.have.length(1);
      expect(responseBody.result[0]).to.deep.equal({
        id: content1Id,
        name: "banana melon kiwi lemon",
        channels,
      });
    });

    it("should filter matching content given channel", async () => {
      const channels = [ randomUUID(), randomUUID() ];
      const content1Id = randomUUID();
      fakeToolApi.addContent("article", content1Id, { attributes: { name: "banana", channels } });
      const content2Id = randomUUID();
      fakeToolApi.addContent("article", content2Id, { attributes: { name: "banana", channel: channels[0] } });

      const response1 = await fetch(`${baseUrl}/article/autocomplete?keyword=ban&channel=${channels[0]}`);
      const responseBody1 = await response1.json();

      expect(response1.status).to.eql(200);
      expect(responseBody1).to.have.property("result");
      expect(responseBody1.result).to.have.length(2);

      const response2 = await fetch(`${baseUrl}/article/autocomplete?keyword=ban&channel=${channels[1]}`);
      const responseBody2 = await response2.json();

      expect(response2.status).to.eql(200);
      expect(responseBody2).to.have.property("result");
      expect(responseBody2.result).to.have.length(1);
      expect(responseBody2.result[0].id).to.equal(content1Id);
    });

    describe("filtering by onlyPublished", () => {
      let publishedId, draftId;
      beforeEach(() => {
        fakeToolApi.addType({
          name: "stateful-article",
          properties: { attributes: { type: "object", properties: { name: { type: "string" } } } },
          hasPublishedState: true,
        }, true);
        publishedId = randomUUID();
        fakeToolApi.addContent("stateful-article", publishedId, { attributes: { name: "banana" }, publishedState: "PUBLISHED" });
        draftId = randomUUID();
        fakeToolApi.addContent("stateful-article", draftId, { attributes: { name: "banana" }, publishedState: "DRAFT" });
      });

      it("should only return published content when onlyPublished is true", async () => {
        const response = await fetch(`${baseUrl}/stateful-article/autocomplete?keyword=ban&onlyPublished=true`);
        expect(response.status).to.eql(200);
        const responseBody = await response.json();
        expect(responseBody.result.map((hit) => hit.id)).to.eql([ publishedId ]);
      });

      it("should exclude scheduled content when onlyPublished is true", async () => {
        const oneDay = 24 * 60 * 60 * 1000;
        const yesterday = new Date(Date.now() - oneDay).toISOString();
        const tomorrow = new Date(Date.now() + oneDay).toISOString();
        const scheduledId = randomUUID();
        fakeToolApi.addContent("stateful-article", scheduledId, { attributes: { name: "banana", firstPublishTime: tomorrow }, publishedState: "PUBLISHED" });
        const onlyLastInFutureId = randomUUID();
        fakeToolApi.addContent("stateful-article", onlyLastInFutureId, { attributes: { name: "banana", lastPublishTime: tomorrow }, publishedState: "PUBLISHED" });
        const republishScheduledId = randomUUID();
        fakeToolApi.addContent("stateful-article", republishScheduledId, { attributes: { name: "banana", firstPublishTime: yesterday, lastPublishTime: tomorrow }, publishedState: "PUBLISHED" });

        const response = await fetch(`${baseUrl}/stateful-article/autocomplete?keyword=ban&onlyPublished=true`);
        expect(response.status).to.eql(200);
        const responseBody = await response.json();
        expect(responseBody.result.map((hit) => hit.id)).to.have.members([ publishedId, republishScheduledId ]);
      });

      it("should return content in any state when onlyPublished is not given", async () => {
        const response = await fetch(`${baseUrl}/stateful-article/autocomplete?keyword=ban`);
        expect(response.status).to.eql(200);
        const responseBody = await response.json();
        expect(responseBody.result.map((hit) => hit.id)).to.have.members([ publishedId, draftId ]);
      });

      it("should ignore onlyPublished for types without published state", async () => {
        const articleId = randomUUID();
        fakeToolApi.addContent("article", articleId, { attributes: { name: "banana" } });

        const response = await fetch(`${baseUrl}/article/autocomplete?keyword=ban&onlyPublished=true`);
        expect(response.status).to.eql(200);
        const responseBody = await response.json();
        expect(responseBody.result.map((hit) => hit.id)).to.eql([ articleId ]);
      });
    });
  });

  describe("POST /slug", () => {
    it("should cause a conflict if two entites in the same channel requests the same slug", async () => {
      const channelId = randomUUID();
      const firstContentId = randomUUID();
      let response = await postJson(`${baseUrl}/slug`, {
        channels: [ channelId ],
        desiredPath: "/test-path",
        value: firstContentId,
        valueType: "content",
      });

      expect(response.status).to.eql(200);

      const secondContentId = randomUUID();
      response = await postJson(`${baseUrl}/slug`, {
        channels: [ channelId ],
        desiredPath: "/test-path",
        value: secondContentId,
        valueType: "content",
      });
      expect(response.status).to.eql(409);
    });

    it("should not cause a conflict if an entity requests the same slug multiple times", async () => {
      const channelId = randomUUID();
      const contentID = randomUUID();
      let response = await postJson(`${baseUrl}/slug`, {
        channels: [ channelId ],
        desiredPath: "/test-path",
        value: contentID,
        valueType: "content",
      });
      expect(response.status).to.eql(200);

      response = await postJson(`${baseUrl}/slug`, {
        channels: [ channelId ],
        desiredPath: "/test-path",
        value: contentID,
        valueType: "content",
      });
      expect(response.status).to.eql(200);
    });

    it("should send update event if content exists on slug and slug is created after content", async () => {
      fakeToolApi.clearBaseTypes();

      const channelId = randomUUID();
      const articleID = randomUUID();

      fakeToolApi.addType({
        name: "article",
        properties: { attributes: { type: "object", properties: { name: { type: "string" }, headline: { type: "string" } } } },
        canHaveSlugs: true,
        hasPublishedState: true,
      });

      fakeToolApi.addType({
        name: "section",
        properties: { attributes: { type: "object", properties: { name: { type: "string" } } } },
        canHaveSlugs: true,
      });

      fakeToolApi.addContent("article", articleID, {
        attributes: { headline: "Event?" },
        publishedState: "PUBLISHED",
        firstPublishTime: new Date(Date.now() - 1000),
      });
      expect(events).to.have.length(1);
      let articleMsg = events.pop();
      expect(articleMsg).to.have.property("event", "published");
      expect(articleMsg).to.have.property("id", articleID);
      expect(articleMsg).to.have.property("type", "article");
      expect(events).to.have.length(0);

      let response = await postJson(`${baseUrl}/slug`, {
        channels: [ channelId ],
        desiredPath: "/test-path",
        value: articleID,
        valueType: "article",
      });
      expect(response.status).to.eql(200);
      expect(events).to.have.length(1);
      articleMsg = events.pop();
      expect(articleMsg).to.have.property("event", "published");
      expect(articleMsg).to.have.property("id", articleID);
      expect(articleMsg).to.have.property("type", "article");
      expect(events).to.have.length(0);

      response = await postJson(`${baseUrl}/slug`, {
        channels: [ channelId ],
        desiredPath: "/test-path-faulty",
        value: articleID,
        valueType: "section",
      });
      expect(response.status).to.eql(200);
      expect(events).to.have.length(0);
    });
  });

  describe("GET /slug", () => {
    it("should return existing slug", async () => {
      await fakeToolApi.addSlug({ id });

      const res = await fetch(`${baseUrl}/slug/${id}`);
      expect(res.status).to.equal(200);

      const data = await res.json();
      expect(data).to.have.property("id", id);
      expect(data).to.have.property("publishTime");
    });

    it("should return 404 for non-existing slug", async () => {
      const res = await fetch(`${baseUrl}/slug/${id}`);
      expect(res.status).to.equal(404);
    });
  });

  describe("GET /slug/byValue", () => {
    it("should return existing slugs, sorted by publishTime", async () => {
      const articleId = randomUUID();
      const slugId1 = randomUUID();
      const slugId2 = randomUUID();
      const slugId3 = randomUUID();
      const slugId4 = randomUUID();
      const publishTime1 = "2024-01-01T09:00:00.000Z";
      const publishTime2 = "2024-01-01T11:00:00.000Z";
      const publishTime3 = new Date("2024-01-01T10:00:00.000Z");
      const publishTime4 = new Date("2024-01-01T12:00:00.000Z");

      await fakeToolApi.addSlug({ id: slugId1, value: articleId, publishTime: publishTime1 });
      await fakeToolApi.addSlug({ id: slugId2, value: articleId, publishTime: publishTime2 });
      await fakeToolApi.addSlug({ id: slugId3, value: articleId, publishTime: publishTime3 });
      await fakeToolApi.addSlug({ id: slugId4, value: articleId, publishTime: publishTime4 });

      const res = await fetch(`${baseUrl}/slug/byValue/${articleId}`);
      expect(res.status).to.equal(200);

      const data = await res.json();
      expect(data).to.deep.equal({
        slugs: [
          {
            id: slugId4,
            value: articleId,
            publishTime: publishTime4.toISOString(),
          },
          {
            id: slugId2,
            value: articleId,
            publishTime: publishTime2,
          },
          {
            id: slugId3,
            value: articleId,
            publishTime: publishTime3.toISOString(),
          },
          {
            id: slugId1,
            value: articleId,
            publishTime: publishTime1,
          },
        ],
      });
    });

    it("should return the empty array for non-existing article GUID", async () => {
      const res = await fetch(`${baseUrl}/slug/byValue/${id}`);
      expect(res.status).to.equal(200);

      const data = await res.json();
      expect(data).to.deep.equal({ slugs: [] });
    });
  });

  describe("Files", () => {
    [ "external-files", "internal-files" ].forEach((kindOfFile) => {
      it(`should return a signed upload url for ${kindOfFile}`, async () => {
        let res = await fetch(`${baseUrl}/${kindOfFile}/get-signed-upload-url?filename=foo.mp4&contentType=video%2Fmp4`);
        expect(res.ok).to.be.true;
        const data = await res.json();

        expect(data).to.have.property("contentType", "video/mp4");
        expect(data).to.have.property("filepath");
        expect(data.filepath).to.match(/foo.mp4$/);
        expect(data).to.have.property("url");
        expect(data.url).to.match(new RegExp(`^https://gcs-${kindOfFile}-bucket/.*/foo.mp4$`));
        res = await fetch(data.url, { method: "PUT", headers: data.headers });
        expect(res.ok).to.be.true;
      });

      it(`should not report an unused upload url for ${kindOfFile} as pending`, async () => {
        const res = await fetch(`${baseUrl}/${kindOfFile}/get-signed-upload-url?filename=foo.mp4&contentType=video%2Fmp4`);
        expect(res.ok).to.be.true;

        expect(nock.pendingMocks()).to.eql([]);
      });
    });

    [ "text/html", undefined ].forEach((contentType) => {
      it(`should reject external-files uploads with content type ${contentType || "missing"}`, async () => {
        const query = contentType ? `&contentType=${encodeURIComponent(contentType)}` : "";
        const res = await fetch(`${baseUrl}/external-files/get-signed-upload-url?filename=foo.html${query}`);

        expect(res.status).to.equal(400);
        expect(await res.text()).to.contain("contentType must be one of");
      });
    });

    it("should allow any content type for internal-files", async () => {
      const res = await fetch(`${baseUrl}/internal-files/get-signed-upload-url?filename=foo.html&contentType=text%2Fhtml`);

      expect(res.ok).to.be.true;
    });

    it("should return the size limit header for external-files", async () => {
      const res = await fetch(`${baseUrl}/external-files/get-signed-upload-url?filename=foo.pdf&contentType=application%2Fpdf`);
      const data = await res.json();

      expect(data).to.have.property("headers").that.eql({ "x-goog-content-length-range": "0,209715200" });
    });

    it("should reject an external-files upload without the returned headers", async () => {
      const res = await fetch(`${baseUrl}/external-files/get-signed-upload-url?filename=foo.pdf&contentType=application%2Fpdf`);
      const data = await res.json();

      let error;
      try {
        await fetch(data.url, { method: "PUT" });
      } catch (err) {
        error = err;
      }
      expect(error?.code).to.equal("ERR_NOCK_NO_MATCH");
    });

    it("should not require headers for internal-files uploads", async () => {
      let res = await fetch(`${baseUrl}/internal-files/get-signed-upload-url?filename=foo.pdf&contentType=application%2Fpdf`);
      const data = await res.json();

      expect(data).to.not.have.property("headers");
      res = await fetch(data.url, { method: "PUT" });
      expect(res.ok).to.be.true;
    });
  });

  describe("nock", () => {
    it("should not report its routes as pending", async () => {
      expect(nock.pendingMocks()).to.eql([]);
      expect(nock.isDone()).to.be.true;

      await fetch(`${baseUrl}/types`);

      expect(nock.pendingMocks()).to.eql([]);
      expect(nock.isDone()).to.be.true;
    });

    it("should answer again when initialized after nock.cleanAll()", async () => {
      nock.cleanAll();
      fakeToolApi.initNock(baseUrl);

      const res = await fetch(`${baseUrl}/types`);
      expect(res.status).to.equal(200);
    });

    it("should not register its routes twice when initialized again", () => {
      // Start from the fake's routes only, without interceptors left by earlier tests
      nock.cleanAll();
      fakeToolApi.initNock(baseUrl);
      const routeCount = nock.activeMocks().length;
      expect(routeCount).to.be.above(0);

      fakeToolApi.initNock(baseUrl);
      expect(nock.activeMocks()).to.have.length(routeCount);

      nock.cleanAll();
      fakeToolApi.initNock(baseUrl);
      expect(nock.activeMocks()).to.have.length(routeCount);
    });

    // nock 13 only intercepts the http module, which native fetch doesn't use
    const describeNock14 = nockMajorVersion >= 14 ? describe : describe.skip;
    describeNock14("with native fetch", () => {
      it("should support PUT:ing and GET:ing a working copy", async () => {
        const url = `${baseUrl}/article/${randomUUID()}/working-copy`;
        const putRes = await globalThis.fetch(url, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Hello" }),
        });
        expect(putRes.ok).to.be.true;

        const getRes = await globalThis.fetch(url);
        expect(getRes.status).to.equal(200);
        expect((await getRes.json()).name).to.equal("Hello");
      });
    });
  });
});

async function postJson(url, obj) {
  return await fetch(url, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(obj),
  });
}

async function putJson(url, obj) {
  return await fetch(url, {
    method: "PUT",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(obj),
  });
}
