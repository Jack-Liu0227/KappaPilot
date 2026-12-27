"""Queries and metadata normalization for supported paper sources."""
from datetime import date
import hashlib
from html import unescape
import os
import re
from urllib.parse import quote, urlencode, urlsplit
from xml.etree import ElementTree as ET

from http_client import request


def arxiv(query, limit):
    params = {"max_results": limit, "sortBy": "relevance"}
    if query.startswith("id:"):
        params["id_list"] = query[3:]
    else:
        params["search_query"] = query if ":" in query else " AND ".join('all:"' + term + '"' for term in re.findall(r"[\w-]+", query))
    root = ET.fromstring(request("https://export.arxiv.org/api/query?" + urlencode(params), raw=True))
    ns = "{http://www.w3.org/2005/Atom}"
    papers = []
    for item in root.findall(ns + "entry"):
        identifier = item.findtext(ns + "id").split("/abs/")[-1]
        title = " ".join(item.findtext(ns + "title", "").split())
        if identifier.startswith("http") or title == "Error":
            raise RuntimeError(item.findtext(ns + "summary", "arXiv returned an error"))
        papers.append({
            "paper_id": identifier, "title": title,
            "authors": [person.findtext(ns + "name") for person in item.findall(ns + "author")],
            "abstract": item.findtext(ns + "summary", "").strip(),
            "published": item.findtext(ns + "published"),
            "url": "https://arxiv.org/abs/" + identifier,
            "pdf_url": "https://arxiv.org/pdf/" + identifier, "source": "arxiv",
        })
    return papers


def _clean_html(text):
    return unescape(re.sub(r"<[^>]*>", "", str(text or ""))).strip()


def europe_pmc(query, limit):
    params = urlencode({"query": query, "format": "json", "resultType": "core", "pageSize": limit})
    payload = request("https://www.ebi.ac.uk/europepmc/webservices/rest/search?" + params, timeout=15)
    if "hitCount" not in payload or not isinstance(payload.get("resultList", {}).get("result"), list):
        raise ValueError("Europe PMC returned an invalid result list")
    papers = []
    for item in payload["resultList"]["result"]:
        if not item.get("id") or not item.get("title"):
            continue
        pmcid = item.get("pmcid") or ""
        open_xml = ("https://www.ebi.ac.uk/europepmc/webservices/rest/" + pmcid + "/fullTextXML"
                    if item.get("isOpenAccess") == "Y" and re.fullmatch(r"PMC\d+", pmcid) else None)
        title = _clean_html(item["title"])
        if item.get("doi"):
            record = doi_record(item["doi"], title, "europe_pmc")
        else:
            record = {"paper_id": f"{item.get('source')}:{item['id']}", "title": title, "source": "europe_pmc",
                      "url": "https://europepmc.org/article/" + quote(item.get("source") or "") + "/" + quote(item["id"])}
        pub_types = (item.get("pubTypeList") or {}).get("pubType") or []
        is_review = any("review" in str(t).lower() for t in pub_types)
        cited_by = item.get("citedByCount")
        j_info = item.get("journalInfo") or {}
        papers.append(dict(record, year=item.get("pubYear"),
                                 authors=[person["fullName"] for person in (item.get("authorList") or {}).get("author", [])
                                          if person.get("fullName")],
                                 venue=(j_info.get("journal") or {}).get("medlineAbbreviation") or (j_info.get("journal") or {}).get("title"),
                                 volume=j_info.get("volume") or item.get("journalVolume") or "",
                                 issue=j_info.get("issue") or "",
                                 pages=item.get("pageInfo") or "",
                                 abstract=_clean_html(item.get("abstractText") or ""),
                                 open_xml=open_xml if item.get("doi") else None,
                                 cited_by_count=int(cited_by) if isinstance(cited_by, (int, str)) and str(cited_by).isdigit() else 0,
                                 work_type="review" if is_review else "article"))
    return papers


def semantic_scholar(query, limit):
    fields = "title,abstract,authors,year,venue,journal,citationCount,publicationTypes,url,externalIds,openAccessPdf"
    params = urlencode({"query": query, "limit": limit, "fields": fields})
    key = os.getenv("SEMANTIC_SCHOLAR_API_KEY")
    payload = request("https://api.semanticscholar.org/graph/v1/paper/search?" + params,
                      headers={"x-api-key": key} if key else None)
    rows = []
    for row in payload.get("data", []):
        pub_types = row.get("publicationTypes") or []
        is_review = any("review" in str(t).lower() for t in pub_types)
        journal = row.get("journal") or {}
        rows.append({
            "paper_id": row["paperId"], "title": _clean_html(row["title"]), "abstract": _clean_html(row.get("abstract")),
            "authors": [person["name"] for person in row.get("authors", [])],
            "year": row.get("year"), "venue": journal.get("name") or row.get("venue"),
            "volume": journal.get("volume") or "", "pages": journal.get("pages") or "",
            "doi": (row.get("externalIds") or {}).get("DOI"),
            "url": row.get("url"), "pdf_url": (row.get("openAccessPdf") or {}).get("url"),
            "cited_by_count": int(row.get("citationCount") or 0),
            "work_type": "review" if is_review else "article",
            "source": "semantic_scholar",
        })
    return rows


def doi_record(doi, title, source, **metadata):
    doi = re.sub(r"^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)", "", doi.strip(), flags=re.I).casefold()
    return {"paper_id": f"doi:{doi}", "doi": doi, "title": title, "source": source,
            "url": "https://doi.org/" + quote(doi), **metadata}


def open_license(value):
    uri = urlsplit(value or "")
    return (uri.scheme in {"https", "http"} and uri.hostname in {"creativecommons.org", "www.creativecommons.org"}
            and uri.path.startswith(("/licenses/", "/publicdomain/zero/", "/publicdomain/mark/")))


def public_pdf(value, media_type=None):
    uri = urlsplit(value or "")
    return (uri.scheme == "https" and uri.hostname and not (uri.username or uri.password)
            and (media_type == "application/pdf" or uri.path.lower().rstrip("/").endswith((".pdf", "/pdf"))))


def crossref(query, limit, offset=0):
    params = urlencode({"query.bibliographic": query, "filter": "type:journal-article", "rows": limit,
                        "offset": offset, "select": "DOI,title,author,issued,container-title,short-container-title,volume,issue,page,license,link,abstract"})
    payload = request("https://api.crossref.org/works?" + params, timeout=15)
    items = (payload.get("message") or {}).get("items")
    if payload.get("status") != "ok" or not isinstance(items, list):
        raise ValueError("Crossref returned an invalid works list")
    papers = []
    for row in items:
        title = _clean_html(next(iter(row.get("title") or []), ""))
        if not row.get("DOI") or not title:
            continue
        years = (row.get("issued") or {}).get("date-parts") or [[]]
        versions = {license["content-version"] for license in row.get("license") or []
                    if license.get("content-version") and open_license(license.get("URL"))
                    and "0001-01-01" <= (license.get("start") or {}).get("date-time", "")[:10]
                    <= date.today().isoformat()}
        pdf = next((link["URL"] for link in row.get("link") or []
                    if link.get("content-version") in versions and public_pdf(link.get("URL"), link.get("content-type"))), None)
        venue = next(iter(row.get("short-container-title") or row.get("container-title") or []), None)
        papers.append(doi_record(row["DOI"], title, "crossref", year=next(iter(years[0]), None),
                                 authors=[author.get("name") or " ".join(filter(None, (author.get("given"), author.get("family"))))
                                          for author in row.get("author") or []],
                                 venue=_clean_html(venue) if venue else None,
                                 volume=str(row.get("volume") or ""),
                                 issue=str(row.get("issue") or ""),
                                 pages=str(row.get("page") or ""),
                                 abstract=_clean_html(row.get("abstract") or ""),
                                 pdf_url=pdf, open_access_hint=bool(versions)))
    return papers


def datacite(query, limit):
    # Quote keywords so user's punctuation and operators cannot change the work-type filter.
    keywords = " AND ".join(f'"{term}"' for term in re.findall(r"[^\W_]+", query))
    if not keywords:
        raise ValueError("DataCite search requires at least one keyword")
    types = ("JournalArticle", "Preprint", "Report", "Dissertation", "ConferencePaper")
    params = urlencode({"query": f"({keywords}) AND types.resourceTypeGeneral:({' OR '.join(types)})",
                        "page[size]": limit})
    payload = request("https://api.datacite.org/dois?" + params, timeout=15)
    if not isinstance(payload.get("data"), list) or payload.get("errors"):
        raise ValueError("DataCite returned an invalid works list")
    papers = []
    for entry in payload["data"]:
        row = entry.get("attributes") or {}
        title = next((item["title"] for item in row.get("titles") or [] if item.get("title")), "")
        if not row.get("doi") or not title.strip() or (row.get("types") or {}).get("resourceTypeGeneral") not in types:
            continue
        licensed = any(open_license(rights.get("rightsUri")) for rights in row.get("rightsList") or [])
        pdf = next((url for url in row.get("contentUrl") or [] if public_pdf(url)), None) if licensed else None
        papers.append(doi_record(row["doi"], title.strip(), "datacite", year=row.get("publicationYear"),
                                 authors=[item["name"] for item in row.get("creators") or [] if item.get("name")],
                                 abstract=next((item.get("description") for item in row.get("descriptions") or []
                                                if item.get("descriptionType") == "Abstract"), None),
                                 pdf_url=pdf, open_access_hint=licensed))
    return papers


def _openalex_abstract(inverted_index):
    if not isinstance(inverted_index, dict) or not inverted_index:
        return ""
    positions = []
    for word, indices in inverted_index.items():
        if not isinstance(word, str) or not isinstance(indices, list):
            continue
        for pos in indices:
            if isinstance(pos, int) and pos >= 0:
                positions.append((pos, word))
    if not positions:
        return ""
    positions.sort()
    return " ".join(word for _, word in positions)


def openalex(query, limit, *, work_type=None, sort=None, open_access_only=False):
    query_params = {
        "search": query,
        "per-page": min(limit, 50),
        "select": "id,doi,title,publication_year,type,cited_by_count,biblio,authorships,primary_location,open_access,best_oa_location,abstract_inverted_index",
    }
    filters = []
    if work_type:
        filters.append(f"type:{work_type}")
    if open_access_only:
        filters.append("open_access.is_oa:true")
    if filters:
        query_params["filter"] = ",".join(filters)
    if sort:
        query_params["sort"] = sort
    params = urlencode(query_params)
    payload = request("https://api.openalex.org/works?" + params, timeout=15)
    items = payload.get("results")
    if not isinstance(items, list):
        raise ValueError("OpenAlex returned an invalid works list")
    papers = []
    for row in items:
        title = _clean_html(row.get("title") or "")
        if not title:
            continue
        doi = row.get("doi")
        oa = row.get("open_access") or {}
        best = row.get("best_oa_location") or {}
        pdf = best.get("pdf_url") or oa.get("oa_url")
        pdf_url = pdf if public_pdf(pdf) else None
        venue = ((row.get("primary_location") or {}).get("source") or {}).get("display_name")
        biblio = row.get("biblio") or {}
        first_p, last_p = str(biblio.get("first_page") or "").strip(), str(biblio.get("last_page") or "").strip()
        pages = f"{first_p}-{last_p}" if first_p and last_p and first_p != last_p else first_p
        authors = [((a.get("author") or {}).get("display_name") or "").strip()
                   for a in (row.get("authorships") or []) if ((a.get("author") or {}).get("display_name") or "").strip()]
        abstract = _openalex_abstract(row.get("abstract_inverted_index"))
        if doi:
            record = doi_record(doi, title, "openalex")
        else:
            wid = str(row.get("id") or title).rsplit("/", 1)[-1]
            record = {"paper_id": f"openalex:{wid}", "title": title, "source": "openalex", "url": str(row.get("id") or "")}
        papers.append({**record, "year": row.get("publication_year"), "authors": authors,
                       "venue": _clean_html(venue) if venue else None,
                       "volume": str(biblio.get("volume") or ""),
                       "issue": str(biblio.get("issue") or ""),
                       "pages": pages,
                       "abstract": abstract, "pdf_url": pdf_url, "open_access_hint": bool(oa.get("is_oa")),
                       "cited_by_count": int(row.get("cited_by_count") or 0),
                       "work_type": str(row.get("type") or "article")})
    return papers


def tavily(query, limit, topic):
    key = os.getenv("TAVILY_API_KEY")
    if not key:
        raise RuntimeError("Set TAVILY_API_KEY for Tavily search")
    payload = request("https://api.tavily.com/search",
                      {"query": query, "max_results": min(limit, 20),
                       "topic": "general" if topic == "academic" else topic},
                      {"Authorization": f"Bearer {key}"})
    return [{
        "paper_id": hashlib.sha256(row["url"].encode()).hexdigest()[:24],
        "title": row.get("title", ""), "abstract": row.get("content", ""),
        "url": row["url"], "published": row.get("published_date"), "source": "tavily",
        "evidence": "web_excerpt",
    } for row in payload.get("results", [])]
