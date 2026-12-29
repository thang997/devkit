// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { MQ_DEFAULTS, asGrpcOpts, compactGrpcOpts, grpcBadgeGroup, grpcBody, grpcShape, asKind, asMqOpts, compactMqOpts, formatXml, graphqlBody, isStreamKind, mqArgs, parseWsdl, soapEnvelope, soapHeaders, switchSoapVersion, withDefaults, wsdlUrlOf, type MqOpts } from "./protocols";

describe("graphqlBody", () => {
  it("query + variables + operationName", () => {
    expect(JSON.parse(graphqlBody("query Q { a }", '{"id": 1}', "Q"))).toEqual({ query: "query Q { a }", variables: { id: 1 }, operationName: "Q" });
  });
  it("bỏ variables rỗng", () => {
    expect(JSON.parse(graphqlBody("{ a }", "  "))).toEqual({ query: "{ a }" });
  });
  it("variables sai JSON / không phải object → lỗi", () => {
    expect(() => graphqlBody("{ a }", "{id:1}")).toThrow(/variables/);
    expect(() => graphqlBody("{ a }", "[1]")).toThrow(/object/);
  });
});

describe("SOAP", () => {
  it("header theo phiên bản", () => {
    expect(soapHeaders("1.1", "urn:Add")).toEqual([
      { name: "Content-Type", value: "text/xml; charset=utf-8" },
      { name: "SOAPAction", value: '"urn:Add"' },
    ]);
    expect(soapHeaders("1.2", "urn:Add")).toEqual([{ name: "Content-Type", value: 'application/soap+xml; charset=utf-8; action="urn:Add"' }]);
    expect(soapHeaders("1.2", "")).toEqual([{ name: "Content-Type", value: "application/soap+xml; charset=utf-8" }]);
  });
  it("header người dùng tự đặt thắng mặc định", () => {
    const h = withDefaults([{ name: "content-type", value: "x" }], soapHeaders("1.1", "a"));
    expect(h).toEqual([{ name: "content-type", value: "x" }, { name: "SOAPAction", value: '"a"' }]);
  });
  it("envelope + đổi phiên bản", () => {
    const e = soapEnvelope("1.1", "<a/>");
    expect(e).toContain('xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"');
    expect(e).toContain("    <a/>");
    expect(switchSoapVersion(e, "1.2")).toContain("http://www.w3.org/2003/05/soap-envelope");
  });
  it("formatXml", () => {
    expect(formatXml("<a><b>1</b><c><d/></c><!-- x --></a>")).toBe("<a>\n  <b>1</b>\n  <c>\n    <d/>\n  </c>\n  <!-- x -->\n</a>");
    expect(formatXml('<?xml version="1.0"?><a/>')).toBe('<?xml version="1.0"?>\n<a/>');
  });
  it("wsdlUrlOf", () => {
    expect(wsdlUrlOf("http://h/svc.asmx")).toBe("http://h/svc.asmx?wsdl");
    expect(wsdlUrlOf("http://h/svc?x=1")).toBe("http://h/svc?x=1&wsdl");
    expect(wsdlUrlOf("http://h/svc?WSDL")).toBe("http://h/svc?WSDL");
  });
  it("asKind", () => {
    expect(asKind("graphql")).toBe("graphql");
    expect(asKind(undefined)).toBe("http");
    expect(asKind("thrift")).toBe("http");
  });
});

const WSDL = `<?xml version="1.0"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
  xmlns:soap12="http://schemas.xmlsoap.org/wsdl/soap12/" xmlns:s="http://www.w3.org/2001/XMLSchema"
  xmlns:tns="http://tempuri.org/" targetNamespace="http://tempuri.org/">
  <wsdl:types>
    <s:schema targetNamespace="http://tempuri.org/" elementFormDefault="qualified">
      <s:element name="Add"><s:complexType><s:sequence>
        <s:element name="intA" type="s:int"/><s:element name="intB" type="s:int"/>
      </s:sequence></s:complexType></s:element>
      <s:element name="AddResponse"><s:complexType><s:sequence><s:element name="AddResult" type="s:int"/></s:sequence></s:complexType></s:element>
    </s:schema>
  </wsdl:types>
  <wsdl:message name="AddSoapIn"><wsdl:part name="parameters" element="tns:Add"/></wsdl:message>
  <wsdl:message name="AddSoapOut"><wsdl:part name="parameters" element="tns:AddResponse"/></wsdl:message>
  <wsdl:portType name="CalcSoap"><wsdl:operation name="Add"><wsdl:input message="tns:AddSoapIn"/><wsdl:output message="tns:AddSoapOut"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="CalcSoap" type="tns:CalcSoap">
    <soap:binding transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="Add"><soap:operation soapAction="http://tempuri.org/Add" style="document"/></wsdl:operation>
  </wsdl:binding>
  <wsdl:binding name="CalcSoap12" type="tns:CalcSoap">
    <soap12:binding transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="Add"><soap12:operation soapAction="http://tempuri.org/Add" style="document"/></wsdl:operation>
  </wsdl:binding>
  <wsdl:service name="Calc">
    <wsdl:port name="CalcSoap" binding="tns:CalcSoap"><soap:address location="http://www.dneonline.com/calculator.asmx"/></wsdl:port>
    <wsdl:port name="CalcSoap12" binding="tns:CalcSoap12"><soap12:address location="http://www.dneonline.com/calculator.asmx"/></wsdl:port>
  </wsdl:service>
</wsdl:definitions>`;

describe("parseWsdl", () => {
  it("operation, action, phiên bản, địa chỉ, envelope mẫu", () => {
    const ops = parseWsdl(WSDL, new DOMParser());
    expect(ops.map((o) => `${o.name} ${o.version}`)).toEqual(["Add 1.1", "Add 1.2"]);
    const a = ops[0];
    expect(a.soapAction).toBe("http://tempuri.org/Add");
    expect(a.address).toBe("http://www.dneonline.com/calculator.asmx");
    expect(a.envelope).toContain('xmlns:tns="http://tempuri.org/"');
    expect(a.envelope).toContain("<tns:intA>?</tns:intA>");
    expect(a.envelope).toContain("<tns:intB>?</tns:intB>");
    expect(ops[1].envelope).toContain("http://www.w3.org/2003/05/soap-envelope");
  });
  it("XML hỏng → lỗi", () => {
    expect(() => parseWsdl("<a><b></a>", new DOMParser())).toThrow();
  });
});

describe("hàng đợi tin (mqArgs / asMqOpts)", () => {
  const o = (p: Partial<MqOpts> = {}) => ({ ...MQ_DEFAULTS, ...p });
  it("asMqOpts bù mặc định, bỏ giá trị lạ; compact chỉ giữ trường khác mặc định", () => {
    expect(asMqOpts({ mode: "x", from: "last", lastN: -3, sasl: "md5", target: 5 })).toEqual({ ...MQ_DEFAULTS, from: "last" });
    expect(compactMqOpts(o({ target: "t", lastN: 20 }))).toEqual({ target: "t" });
  });
  it("RabbitMQ gửi: exchange mặc định cần routing key; có exchange thì key được rỗng", () => {
    expect(() => mqArgs("amqp", "amqp://h", o(), { purpose: "pub" })).toThrow("target");
    expect(mqArgs("amqp", "amqp://h", o({ key: "q1" }), { purpose: "pub" })).toMatchObject({ target: "", key: "q1" });
    expect(mqArgs("amqp", "amqp://h", o({ target: "fan" }), { purpose: "pub" })).toMatchObject({ target: "fan", key: "" });
  });
  it("RabbitMQ nghe: exchange + binding key, hoặc đọc thẳng hàng đợi", () => {
    expect(mqArgs("amqp", "u", o({ target: "ex", key: "send.key", subKey: "a.*" }), { purpose: "sub" })).toMatchObject({ target: "ex", key: "a.*", mode: "exchange" });
    expect(mqArgs("amqp", "u", o({ target: "ex", mode: "queue", subKey: "jobs" }), { purpose: "sub" })).toMatchObject({ target: "jobs", key: "", mode: "queue" });
    expect(() => mqArgs("amqp", "u", o({ mode: "queue" }), { purpose: "sub" })).toThrow("target");
  });
  it("NATS: subject nghe mặc định = subject gửi; request chỉ cho NATS", () => {
    expect(mqArgs("nats", "nats://h", o({ target: "a.b", request: true }), { purpose: "pub" })).toMatchObject({ target: "a.b", request: true });
    expect(mqArgs("nats", "nats://h", o({ target: "a.b" }), { purpose: "sub" }).target).toBe("a.b");
    expect(mqArgs("nats", "nats://h", o({ target: "a.b", subKey: "a.>" }), { purpose: "sub" }).target).toBe("a.>");
    expect(mqArgs("kafka", "k", o({ target: "t", request: true }), { purpose: "pub" }).request).toBe(false);
  });
  it("Kafka: partition số nguyên ≥ 0 hoặc trống; SASL rỗng thì không gửi tài khoản; header rỗng bị bỏ", () => {
    const a = mqArgs("kafka", " k:9092 ", o({ target: "t", partition: "2", username: "u", password: "p" }), { purpose: "pub", headers: [{ name: " x ", value: "1" }, { name: "", value: "2" }] });
    expect(a).toMatchObject({ url: "k:9092", partition: 2, username: "", password: "", headers: [["x", "1"]] });
    expect(mqArgs("kafka", "k", o({ target: "t", sasl: "PLAIN", username: "u" }), { purpose: "sub" })).toMatchObject({ partition: null, username: "u", sasl: "PLAIN" });
    expect(() => mqArgs("kafka", "k", o({ target: "t", partition: "1.5" }), { purpose: "pub" })).toThrow("partition");
    expect(() => mqArgs("kafka", "", o({ target: "t" }), { purpose: "pub" })).toThrow("url");
  });
  it("isStreamKind / asKind", () => {
    expect(asKind("kafka")).toBe("kafka");
    expect(isStreamKind("nats")).toBe(true);
    expect(isStreamKind("soap")).toBe(false);
  });
});

describe("gRPC (phần thuần)", () => {
  it("asGrpcOpts / compact", () => {
    expect(asGrpcOpts({ method: "a.B/C", protoFiles: ["x.proto", "", 3], importPaths: "no" })).toEqual({ method: "a.B/C", protoFiles: ["x.proto"], importPaths: [] });
    expect(compactGrpcOpts({ method: "", protoFiles: [], importPaths: [] })).toEqual({});
    expect(asKind("grpc")).toBe("grpc");
    expect(isStreamKind("grpc")).toBe(true);
  });
  it("kiểu gọi + nhóm màu mã trạng thái", () => {
    expect(grpcShape({ clientStreaming: false, serverStreaming: false })).toBe("unary");
    expect(grpcShape({ clientStreaming: true, serverStreaming: true })).toBe("bidi");
    expect(grpcShape({ clientStreaming: false, serverStreaming: true })).toBe("server stream");
    expect([0, 3, 5, 16, 4, 13, 14].map(grpcBadgeGroup)).toEqual([2, 4, 4, 4, 5, 5, 5]);
  });
  it("thân hiển thị: một tin / mảng khi streaming / lỗi không có tin", () => {
    const ok = { status: 0, statusName: "OK", message: "" };
    expect(grpcBody({ ...ok, messages: ['{"a":1}'] }, false)).toBe('{"a":1}');
    expect(JSON.parse(grpcBody({ ...ok, messages: ['{"a":1}', '{"a":2}'] }, true))).toEqual([{ a: 1 }, { a: 2 }]);
    expect(JSON.parse(grpcBody({ ...ok, messages: [] }, true))).toEqual([]);
    expect(JSON.parse(grpcBody({ status: 5, statusName: "NotFound", message: "x", messages: [] }, false))).toEqual({ code: "NotFound", message: "x" });
  });
});
