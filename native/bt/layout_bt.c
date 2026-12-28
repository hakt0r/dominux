#include "bt.h"
#include "bt_abi.h"

#include <stddef.h>
#include <stdio.h>

#define SIZE_AS(label, type) printf("sizeof(%s) = %zu\n", label, sizeof(type))
#define FIELD_AS(label, type, field) printf("offsetof(%s, %s) = %zu\n", label, #field, offsetof(type, field))

int main(void)
{
    SIZE_AS("dxbt_event", dxbt_event);
    FIELD_AS("dxbt_event", dxbt_event, kind);
    FIELD_AS("dxbt_event", dxbt_event, fd);
    FIELD_AS("dxbt_event", dxbt_event, token);
    FIELD_AS("dxbt_event", dxbt_event, error);
    FIELD_AS("dxbt_event", dxbt_event, len);
    FIELD_AS("dxbt_event", dxbt_event, reserved);
    FIELD_AS("dxbt_event", dxbt_event, data);

    SIZE_AS("dxbt_sockaddr_hci", dxbt_sockaddr_hci);
    SIZE_AS("dxbt_sockaddr_l2", dxbt_sockaddr_l2);
    FIELD_AS("dxbt_sockaddr_l2", dxbt_sockaddr_l2, psm);
    FIELD_AS("dxbt_sockaddr_l2", dxbt_sockaddr_l2, bdaddr);
    FIELD_AS("dxbt_sockaddr_l2", dxbt_sockaddr_l2, cid);
    FIELD_AS("dxbt_sockaddr_l2", dxbt_sockaddr_l2, bdaddr_type);
    SIZE_AS("dxbt_sockaddr_rc", dxbt_sockaddr_rc);
    SIZE_AS("dxbt_sockaddr_sco", dxbt_sockaddr_sco);

    SIZE_AS("dxbt_hidp_connadd_req", dxbt_hidp_connadd_req);
    FIELD_AS("dxbt_hidp_connadd_req", dxbt_hidp_connadd_req, rd_size);
    FIELD_AS("dxbt_hidp_connadd_req", dxbt_hidp_connadd_req, rd_data);
    FIELD_AS("dxbt_hidp_connadd_req", dxbt_hidp_connadd_req, subclass);
    FIELD_AS("dxbt_hidp_connadd_req", dxbt_hidp_connadd_req, vendor);
    FIELD_AS("dxbt_hidp_connadd_req", dxbt_hidp_connadd_req, product);
    FIELD_AS("dxbt_hidp_connadd_req", dxbt_hidp_connadd_req, version);
    FIELD_AS("dxbt_hidp_connadd_req", dxbt_hidp_connadd_req, name);
    SIZE_AS("dxbt_hidp_conndel_req", dxbt_hidp_conndel_req);

    SIZE_AS("dxbt_uhid_create2_req", dxbt_uhid_create2_req);
    FIELD_AS("dxbt_uhid_create2_req", dxbt_uhid_create2_req, rd_size);
    FIELD_AS("dxbt_uhid_create2_req", dxbt_uhid_create2_req, rd_data);
    SIZE_AS("dxbt_uhid_input2_req", dxbt_uhid_input2_req);
    SIZE_AS("dxbt_uhid_event", dxbt_uhid_event);
    return 0;
}
